import { createHmac, generateKeyPairSync, randomBytes, randomUUID, verify, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in for the Coinbase Business Checkouts API, written from the OpenAPI spec and not
// from our client: https://docs.cdp.coinbase.com/api-reference/business-api/rest-api/checkouts-spec.yaml
// It rejects what the spec says is rejected, so a request that works here is well-formed.
//
// What it cannot tell us is how the real service behaves beyond its documentation.

type Refund = {
  id: string;
  checkoutId: string;
  amount: string;
  currency: string;
  status: string;
  reason?: string;
  transactionHash?: string;
  createdAt: string;
};
type MockCheckout = Record<string, unknown> & {
  id: string;
  status: string;
  amount: string;
  currency: string;
  metadata?: Record<string, string>;
  refunds?: Refund[];
};

/**
 * What to do with the next request to an operation, instead of answering normally.
 * `drop` and `hang` come in two flavours, because the client cannot tell them apart and
 * the money can: the request was either carried out or not.
 */
export type Fault =
  | { kind: "drop" | "hang"; processed: boolean }
  | { kind: "status"; status: number }
  | { kind: "garbage"; processed: boolean };
type Operation = "create" | "get" | "refund";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AMOUNT = /^\d+(\.\d{1,2})?$/;

export class MockCoinbase {
  readonly checkouts = new Map<string, MockCheckout>();
  readonly requests: Array<{ op: Operation; key?: string; body?: Record<string, unknown> }> = [];
  /** Consumed first to last, one per request to that operation. */
  readonly faults: Record<Operation, Fault[]> = { create: [], get: [], refund: [] };
  /** Refunds are asynchronous; set to COMPLETED or FAILED to have them decided at once. */
  refundStatus = "PENDING";
  /** Turn off to act like a provider that does not tell which refund is whose. */
  echoReason = true;

  readonly apiKeyId = "mock-key";
  readonly apiKeySecret: string;
  readonly webhookSecret = randomBytes(16).toString("hex");
  private readonly publicKey: KeyObject;
  private readonly nonces = new Set<string>();
  private readonly idempotent = new Map<string, { target: string; result: object }>();
  private server?: Server;

  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = privateKey.export({ format: "jwk" });
    this.publicKey = publicKey;
    this.apiKeySecret = Buffer.concat([
      Buffer.from(jwk.d!, "base64url"),
      Buffer.from(jwk.x!, "base64url"),
    ]).toString("base64");
  }

  async start(port = 0): Promise<string> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => reply(res, 500, "internal_server_error", String(err)));
    });
    await new Promise<void>((done) => this.server!.listen(port, "127.0.0.1", done));
    return this.url;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}/api/v1/checkouts`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((done) => this.server?.close(done));
  }

  /** The buyer pays, and the payment is confirmed on-chain. */
  pay(id: string, changes: Record<string, unknown> = {}): MockCheckout {
    const checkout = this.checkouts.get(id)!;
    return Object.assign(checkout, {
      status: "COMPLETED",
      transactionHash: `0x${randomBytes(32).toString("hex")}`,
      settlement: { totalAmount: checkout.amount, feeAmount: "0.00", netAmount: checkout.amount, currency: "USDC" },
      ...changes,
    });
  }

  setStatus(id: string, status: string): void {
    this.checkouts.get(id)!.status = status;
  }

  /** The chain (or Coinbase) decides on a refund that was accepted earlier. */
  decideRefund(id: string, status: "COMPLETED" | "FAILED"): void {
    const checkout = this.checkouts.get(id)!;
    for (const refund of checkout.refunds ?? []) if (refund.status === "PENDING") this.finish(checkout, refund, status);
  }

  refundsSent(id: string): Refund[] {
    return this.checkouts.get(id)?.refunds ?? [];
  }

  /** A signed delivery, as the docs describe it: body, headers and an HMAC over both. */
  delivery(
    id: string,
    eventType: string,
    opts: { secret?: string; at?: number } = {}
  ): { body: string; headers: Record<string, string> } {
    const body = JSON.stringify({ ...this.checkouts.get(id), eventType });
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-event-id": randomUUID(),
      "x-event-type": eventType,
    };
    const t = Math.floor((opts.at ?? Date.now()) / 1000);
    const names = "content-type x-event-id x-event-type";
    const values = names.split(" ").map((n) => headers[n]).join(".");
    const hmac = (text: string) => createHmac("sha256", opts.secret ?? this.webhookSecret).update(text).digest("hex");
    headers["x-webhook-signature"] =
      `t=${t},v0=${hmac(`${t}.${body}`)},h=${names},v1=${hmac(`${t}.${names}.${values}.${body}`)}`;
    return { body, headers };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const path = req.url!.split("?")[0];
    const match = path.match(/^(?:\/sandbox)?\/api\/v1\/checkouts(?:\/([^/]+)(\/refund)?)?$/);
    if (!match) return reply(res, 404, "not_found", "no such endpoint");
    const denied = this.checkToken(req, path);
    if (denied) return reply(res, 401, "unauthorized", denied);

    const [, id, refund] = match;
    const op: Operation = refund ? "refund" : id ? "get" : "create";
    if (req.method !== (op === "get" ? "GET" : "POST")) return reply(res, 404, "not_found", "no such endpoint");
    const key = req.headers["x-idempotency-key"] as string | undefined;
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    this.requests.push({ op, key, body });

    const fault = this.faults[op].shift();
    if (fault?.kind === "status") return reply(res, fault.status, "error", "injected");
    if (fault && !fault.processed) return this.misbehave(fault, res);
    const [status, result] = this.perform(op, id, key, body);
    if (fault) return this.misbehave(fault, res);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  }

  private misbehave(fault: Fault, res: ServerResponse): void {
    if (fault.kind === "drop") res.destroy();
    if (fault.kind === "garbage") res.writeHead(200).end("<html>upstream error</html>");
    // `hang`: never answers. The client has to give up by itself.
  }

  private perform(op: Operation, id: string, key: string | undefined, body: Record<string, unknown>): [number, object] {
    if (key !== undefined && !UUID_V4.test(key)) return refuse(400, "invalid_request", "idempotency key is not a UUID v4");
    if (op === "create") return this.create(key, body);
    const checkout = this.checkouts.get(id);
    if (!checkout) return refuse(404, "not_found", "checkout not found");
    return op === "get" ? [200, checkout] : this.refund(checkout, key, body);
  }

  private create(key: string | undefined, body: Record<string, unknown>): [number, object] {
    const known = key && this.idempotent.get(key);
    if (known) return [201, known.result];
    if (typeof body?.amount !== "string" || !AMOUNT.test(body.amount)) return refuse(400, "invalid_request", "amount");
    if (body.currency !== "USDC") return refuse(400, "invalid_request", "currency");
    for (const url of [body.successRedirectUrl, body.failRedirectUrl]) {
      if (url !== undefined && !/^https:\/\//.test(String(url))) return refuse(400, "invalid_request", "redirect URL must use HTTPS");
    }
    if (body.expiresAt !== undefined && !(Date.parse(String(body.expiresAt)) > Date.now())) {
      return refuse(400, "invalid_request", "expiresAt must be in the future");
    }
    const id = randomBytes(12).toString("hex");
    const now = new Date().toISOString();
    const checkout: MockCheckout = {
      ...(body as { amount: string; currency: string }),
      id,
      uuid: randomUUID(),
      url: `https://payments.coinbase.test/payment-links/${id}`,
      network: "base", // "it reports `base` in every environment"
      address: `0x${"0".repeat(40)}`,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    };
    this.checkouts.set(id, checkout);
    if (key) this.idempotent.set(key, { target: id, result: checkout });
    return [201, checkout];
  }

  private refund(checkout: MockCheckout, key: string | undefined, body: Record<string, unknown>): [number, object] {
    const known = key && this.idempotent.get(key);
    if (known) {
      if (known.target !== checkout.id) return refuse(409, "idempotency_error", "key used for a different checkout");
      return [200, { checkout, refund: known.result }];
    }
    if (typeof body?.amount !== "string" || !AMOUNT.test(body.amount) || Number(body.amount) < 0.01) {
      return refuse(400, "invalid_request", "amount");
    }
    if (!["COMPLETED", "PARTIALLY_REFUNDED"].includes(checkout.status)) return refuse(400, "invalid_request", "not refundable");
    const spent = (checkout.refunds ?? []).filter((r) => r.status !== "FAILED").reduce((n, r) => n + Number(r.amount), 0);
    if (Number(body.amount) > Number(checkout.amount) - spent + 1e-9) return refuse(400, "invalid_request", "exceeds refundable amount");
    const refund: Refund = {
      id: randomBytes(12).toString("hex"),
      checkoutId: checkout.id,
      amount: body.amount,
      currency: "USDC",
      status: "PENDING",
      ...(this.echoReason && body.reason ? { reason: String(body.reason) } : {}),
      createdAt: new Date().toISOString(),
    };
    (checkout.refunds ??= []).push(refund);
    if (this.refundStatus !== "PENDING") this.finish(checkout, refund, this.refundStatus);
    if (key) this.idempotent.set(key, { target: checkout.id, result: refund });
    return [200, { checkout, refund }];
  }

  private finish(checkout: MockCheckout, refund: Refund, status: string): void {
    refund.status = status;
    if (status !== "COMPLETED") return;
    refund.transactionHash = `0x${randomBytes(32).toString("hex")}`;
    checkout.status = Number(refund.amount) === Number(checkout.amount) ? "REFUNDED" : "PARTIALLY_REFUNDED";
  }

  /** https://docs.cdp.coinbase.com/get-started/authentication/jwt-authentication */
  private checkToken(req: IncomingMessage, path: string): string | null {
    const [head, claims, signature] = (req.headers.authorization ?? "").replace(/^Bearer /, "").split(".");
    if (!signature) return "no token";
    const header = JSON.parse(Buffer.from(head, "base64url").toString());
    const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
    const now = Date.now() / 1000;
    if (header.alg !== "EdDSA" || header.kid !== this.apiKeyId) return "wrong key";
    if (!verify(null, Buffer.from(`${head}.${claims}`), this.publicKey, Buffer.from(signature, "base64url"))) return "bad signature";
    if (payload.iss !== "cdp" || payload.sub !== this.apiKeyId) return "wrong issuer or subject";
    if (payload.uri !== `${req.method} ${req.headers.host}${path}`) return `token is for ${payload.uri}`;
    if (payload.nbf > now + 1 || payload.exp < now || payload.exp - payload.nbf > 120) return "outside its lifetime";
    if (!header.nonce || this.nonces.has(header.nonce)) return "token reused";
    this.nonces.add(header.nonce);
    return null;
  }
}

const refuse = (status: number, errorType: string, errorMessage: string): [number, object] => [
  status,
  { errorType, errorMessage },
];

function reply(res: ServerResponse, status: number, errorType: string, errorMessage: string): void {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ errorType, errorMessage }));
}
