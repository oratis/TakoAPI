import {
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
  timingSafeEqual,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
import { errorText } from "@/lib/payments/log";

// Coinbase Business Checkouts client. Server-side only. Endpoints, fields and status names
// follow the OpenAPI spec (read 2026-12-22):
//   https://docs.cdp.coinbase.com/api-reference/business-api/rest-api/checkouts/introduction
//   https://docs.cdp.coinbase.com/api-reference/business-api/rest-api/checkouts-spec.yaml
//
// Configured with CDP_API_KEY_ID + CDP_API_KEY_SECRET. COINBASE_CHECKOUTS_URL replaces the
// live endpoint: the sandbox is https://business.coinbase.com/sandbox/api/v1/checkouts and
// takes the same keys. Unset always means live, so a missing variable can never make
// production hand out real credit for test money.

const LIVE_URL = "https://business.coinbase.com/api/v1/checkouts";
const TIMEOUT_MS = 10_000;

export function coinbaseConfigured(): boolean {
  return !!(process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET);
}

function checkoutsUrl(): string {
  return (process.env.COINBASE_CHECKOUTS_URL || LIVE_URL).replace(/\/+$/, "");
}

export function coinbaseIsLive(): boolean {
  return checkoutsUrl() === LIVE_URL;
}

/**
 * CAIP-2 id of the chain checkouts settle on. Derived from the endpoint because the
 * response's own `network` "reports `base` in every environment":
 * https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/x402-api-integration
 *
 * It is not necessarily the chain or the coin the buyer paid with. The hosted page takes
 * "USDC or USDT", the refund rules mention Solana payers, and no field says which it was:
 * https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/accept-x402-payments
 */
export function settlementNetwork(): string {
  return coinbaseIsLive() ? "eip155:8453" : "eip155:84532";
}

/**
 * A call that did not succeed. `refused` means Coinbase answered and did not act on the
 * request; anything else (timeout, dropped connection, 5xx, an unreadable reply) is
 * `unknown`, because the request may well have been carried out.
 */
export class CoinbaseError extends Error {
  constructor(
    readonly kind: "refused" | "unknown",
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "CoinbaseError";
  }
}

const refundSchema = z.object({
  id: z.string(),
  amount: z.string(),
  status: z.string(), // PENDING | COMPLETED | FAILED
  reason: z.string().nullish(),
  transactionHash: z.string().nullish(),
});

const checkoutSchema = z.object({
  id: z.string().min(1),
  url: z.string(),
  // ACTIVE | PROCESSING | DEACTIVATED | EXPIRED | COMPLETED | FAILED | REFUNDED |
  // PARTIALLY_REFUNDED. Left open: a status we have never heard of must not read as paid.
  status: z.string(),
  amount: z.string(),
  currency: z.string(),
  metadata: z.record(z.string(), z.string()).nullish(),
  settlement: z.object({ totalAmount: z.string(), currency: z.string() }).nullish(),
  transactionHash: z.string().nullish(),
  refunds: z.array(refundSchema).nullish(),
});

export type CoinbaseRefund = z.infer<typeof refundSchema>;
export type Checkout = z.infer<typeof checkoutSchema>;

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * CDP secrets come in two forms: Ed25519 (the default) as base64 of the 32-byte seed
 * followed by the 32-byte public key, or a legacy ECDSA key in PEM, often pasted into an
 * environment variable with literal `\n`.
 * https://docs.cdp.coinbase.com/get-started/authentication/jwt-authentication
 */
function signingKey(secret: string): { alg: "EdDSA" | "ES256"; key: KeyObject } {
  if (secret.includes("-----BEGIN")) {
    return { alg: "ES256", key: createPrivateKey(secret.replace(/\\n/g, "\n")) };
  }
  const raw = Buffer.from(secret, "base64");
  if (raw.length !== 64) throw new Error("not a PEM key and not a 64-byte Ed25519 key");
  const jwk = {
    kty: "OKP",
    crv: "Ed25519",
    d: raw.subarray(0, 32).toString("base64url"),
    x: raw.subarray(32).toString("base64url"),
  };
  return { alg: "EdDSA", key: createPrivateKey({ key: jwk, format: "jwk" }) };
}

/**
 * Bearer token for exactly one request: it names the method, host and path, lives for two
 * minutes, and may not be reused.
 * https://docs.cdp.coinbase.com/coinbase-business/authentication-authorization/api-key-authentication
 */
function bearerToken(method: string, url: URL): string {
  const id = process.env.CDP_API_KEY_ID;
  const secret = process.env.CDP_API_KEY_SECRET;
  if (!id || !secret) throw new Error("not configured");
  const { alg, key } = signingKey(secret);
  const now = Math.floor(Date.now() / 1000);
  const header = { alg, typ: "JWT", kid: id, nonce: randomBytes(16).toString("hex") };
  const claims = {
    sub: id,
    iss: "cdp",
    nbf: now,
    exp: now + 120,
    uri: `${method} ${url.host}${url.pathname}`,
  };
  const unsigned = `${base64url(header)}.${base64url(claims)}`;
  // JWS wants the raw r||s pair for ES256; Node's default is DER. Ed25519 ignores both.
  const signature =
    alg === "EdDSA"
      ? sign(null, Buffer.from(unsigned), key)
      : sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `${unsigned}.${signature.toString("base64url")}`;
}

async function call<T>(
  schema: z.ZodType<T>,
  method: "GET" | "POST",
  path: string,
  body?: object,
  idempotencyKey?: string
): Promise<T> {
  let url: URL;
  let authorization: string;
  try {
    url = new URL(checkoutsUrl() + path);
    authorization = `Bearer ${bearerToken(method, url)}`;
  } catch (err) {
    // Nothing was sent, so nothing can have happened.
    throw new CoinbaseError("refused", `Coinbase is misconfigured: ${errorText(err)}`);
  }

  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: authorization,
        ...(body ? { "Content-Type": "application/json" } : {}),
        // Header name and the UUID v4 requirement: parameter `IdempotencyKey` in the spec.
        ...(idempotencyKey ? { "X-Idempotency-Key": idempotencyKey } : {}),
      },
      body: body && JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    throw new CoinbaseError("unknown", `Coinbase did not answer: ${errorText(err)}`);
  }

  if (!res.ok) {
    // 408 says nothing about whether the request was processed. 409 on a refund means the
    // key "is already associated with a different checkout", which should be impossible
    // here, so it is left to a human instead of being read as "nothing was refunded".
    const refused = res.status >= 400 && res.status < 500 && ![408, 409].includes(res.status);
    throw new CoinbaseError(
      refused ? "refused" : "unknown",
      `Coinbase answered HTTP ${res.status}: ${text.slice(0, 300)}`,
      res.status
    );
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch (err) {
    throw new CoinbaseError("unknown", `Coinbase sent an unreadable reply: ${errorText(err)}`, res.status);
  }
}

/**
 * Create a single-use checkout. The intent id is both the idempotency key, so that
 * repeating the call returns the same checkout, and the metadata that ties a payment back
 * to the intent if we never got to store the checkout id.
 */
export async function createCheckout(order: {
  intentId: string;
  amountUsd: string;
  expiresAt: Date;
  returnUrl: string;
  failUrl: string;
}): Promise<Checkout> {
  const body = {
    amount: order.amountUsd,
    currency: "USDC", // "amount is used directly (no conversion)"
    description: "TakoAPI credit top-up",
    metadata: { intentId: order.intentId },
    expiresAt: order.expiresAt.toISOString(),
    // The API rejects redirect URLs that are not https, which rules out localhost.
    ...(order.returnUrl.startsWith("https://")
      ? { successRedirectUrl: order.returnUrl, failRedirectUrl: order.failUrl }
      : {}),
  };
  const send = () => call(checkoutSchema, "POST", "", body, order.intentId);
  try {
    return await send();
  } catch (err) {
    if (err instanceof CoinbaseError && err.kind === "unknown") return send();
    throw err;
  }
}

export function getCheckout(id: string): Promise<Checkout> {
  return call(checkoutSchema, "GET", `/${encodeURIComponent(id)}`);
}

/** How a refund carries our key, so it can be recognised when its answer never arrived. */
export const refundReason = (refundKey: string) => `TakoAPI refund ${refundKey}`;

/**
 * Send `amountUsd` of a completed checkout back. There is no destination to pass: the API
 * only ever returns money to the wallet that paid.
 *
 * Unlike createCheckout this never repeats itself. Whether it is safe to ask again depends
 * on what we have on record, which only the caller knows.
 */
export async function refundCheckout(
  checkoutId: string,
  amountUsd: string,
  refundKey: string
): Promise<CoinbaseRefund> {
  const { refund } = await call(
    z.object({ refund: refundSchema }),
    "POST",
    `/${encodeURIComponent(checkoutId)}/refund`,
    { amount: amountUsd, currency: "USDC", reason: refundReason(refundKey) },
    refundKey
  );
  return refund;
}

/** Deliveries older (or further in the future) than this are refused, as the docs advise. */
const REPLAY_WINDOW_S = 300;

/**
 * Verify a webhook delivery. The header is `t=<unix seconds>,v0=…,h=<header names>,v1=<hex>`,
 * where v1 is HMAC-SHA256 over `{t}.{h}.{values of those headers joined by "."}.{raw body}`:
 * https://docs.cdp.coinbase.com/webhooks/verify-signatures
 *
 * Takes the body as bytes, because decoding it first (Request.text() drops a BOM and
 * replaces invalid UTF-8) would check something other than what was signed. Refuses
 * everything while COINBASE_WEBHOOK_SECRET is unset.
 */
export function verifyCoinbaseSignature(rawBody: Uint8Array, headers: Headers): boolean {
  const secret = process.env.COINBASE_WEBHOOK_SECRET;
  const signature = headers.get("x-webhook-signature");
  if (!secret || !signature) return false;

  const fields = new Map(
    signature.split(",").map((part) => {
      const eq = part.indexOf("=");
      return [part.slice(0, eq).trim(), part.slice(eq + 1).trim()] as const;
    })
  );
  const t = fields.get("t") ?? "";
  const h = fields.get("h") ?? "";
  const v1 = fields.get("v1") ?? "";
  if (!/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > REPLAY_WINDOW_S) return false;

  let values: string;
  try {
    values = h.split(" ").map((name) => (name ? headers.get(name) ?? "" : "")).join(".");
  } catch {
    return false; // Headers.get throws on a name that is not a valid token
  }
  const expected = createHmac("sha256", secret).update(`${t}.${h}.${values}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(v1, "hex"));
}
