import { createHmac, generateKeyPairSync, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CoinbaseError,
  coinbaseConfigured,
  coinbaseIsLive,
  createCheckout,
  getCheckout,
  refundCheckout,
  settlementNetwork,
  verifyCoinbaseSignature,
} from "@/lib/payments/coinbase";
import { MockCoinbase } from "./mock-coinbase";

const mock = new MockCoinbase();
let url: string;
beforeAll(async () => void (url = await mock.start()));
afterAll(() => mock.stop());
beforeEach(() => {
  vi.stubEnv("CDP_API_KEY_ID", mock.apiKeyId);
  vi.stubEnv("CDP_API_KEY_SECRET", mock.apiKeySecret);
  vi.stubEnv("COINBASE_CHECKOUTS_URL", url);
  vi.stubEnv("COINBASE_WEBHOOK_SECRET", mock.webhookSecret);
  mock.requests.length = 0;
});

const order = (over = {}) => ({
  intentId: randomUUID(),
  amountUsd: "25.00",
  expiresAt: new Date(Date.now() + 3_600_000),
  returnUrl: "https://takoapi.test/return",
  failUrl: "https://takoapi.test/return?failed=1",
  ...over,
});
const failure = (p: Promise<unknown>) => p.then(() => null, (err) => err as CoinbaseError);

describe("which Coinbase we talk to", () => {
  it("is the live one unless told otherwise, in every environment", () => {
    for (const env of ["production", "development", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      for (const unset of [undefined, ""]) {
        vi.stubEnv("COINBASE_CHECKOUTS_URL", unset);
        expect(coinbaseIsLive()).toBe(true);
        expect(settlementNetwork()).toBe("eip155:8453");
      }
    }
    vi.stubEnv("COINBASE_CHECKOUTS_URL", "https://business.coinbase.com/sandbox/api/v1/checkouts");
    expect(coinbaseIsLive()).toBe(false);
    expect(settlementNetwork()).toBe("eip155:84532");
  });

  it("is nobody without both halves of the key", () => {
    expect(coinbaseConfigured()).toBe(true);
    vi.stubEnv("CDP_API_KEY_SECRET", undefined);
    expect(coinbaseConfigured()).toBe(false);
  });
});

describe("requests", () => {
  it("creates a checkout tied to the intent by idempotency key and metadata", async () => {
    const o = order();
    const checkout = await createCheckout(o);
    expect(checkout).toMatchObject({ status: "ACTIVE", amount: "25.00", currency: "USDC", metadata: { intentId: o.intentId } });
    expect(mock.requests[0].key).toBe(o.intentId);
    expect(mock.requests[0].body).toMatchObject({ successRedirectUrl: o.returnUrl, failRedirectUrl: o.failUrl });
    expect((await getCheckout(checkout.id)).id).toBe(checkout.id);
  });

  it("leaves redirects out when they are not https, which the API would reject", async () => {
    await createCheckout(order({ returnUrl: "http://localhost:3102/x", failUrl: "http://localhost:3102/y" }));
    expect(mock.requests[0].body).not.toHaveProperty("successRedirectUrl");
    expect(mock.requests[0].body).not.toHaveProperty("failRedirectUrl");
  });

  it("asks again when no answer came, and ends up with one checkout", async () => {
    const before = mock.checkouts.size;
    mock.faults.create.push({ kind: "drop", processed: true });
    await createCheckout(order());
    expect(mock.requests).toHaveLength(2);
    expect(mock.checkouts.size).toBe(before + 1);
  });

  it("does not ask again when the answer was no", async () => {
    mock.faults.create.push({ kind: "status", status: 403 });
    expect(await failure(createCheckout(order()))).toMatchObject({ kind: "refused", status: 403 });
    expect(mock.requests).toHaveLength(1);
  });

  it("never repeats a refund by itself", async () => {
    const { id } = await createCheckout(order());
    mock.pay(id);
    mock.faults.refund.push({ kind: "drop", processed: true });
    expect(await failure(refundCheckout(id, "5.00", randomUUID()))).toMatchObject({ kind: "unknown" });
    expect(mock.requests.filter((r) => r.op === "refund")).toHaveLength(1);
  });

  it("tells a refusal from an unknown outcome", async () => {
    const { id } = await createCheckout(order());
    const outcome = async (status: number) => {
      mock.faults.get.push({ kind: "status", status });
      return (await failure(getCheckout(id)))?.kind;
    };
    for (const status of [400, 401, 403, 404, 413, 429]) expect([status, await outcome(status)]).toEqual([status, "refused"]);
    for (const status of [408, 409, 500, 502, 503, 504]) expect([status, await outcome(status)]).toEqual([status, "unknown"]);
    mock.faults.get.push({ kind: "garbage", processed: true });
    expect((await failure(getCheckout(id)))?.kind).toBe("unknown");
  });

  it("counts an unusable key as refused, because nothing was sent", async () => {
    vi.stubEnv("CDP_API_KEY_SECRET", "not-a-key");
    const err = await failure(refundCheckout("x", "1.00", randomUUID()));
    expect(err).toMatchObject({ kind: "refused" });
    expect(err?.message).not.toContain("not-a-key");
    expect(mock.requests).toHaveLength(0);
  });

  it("signs with a legacy ECDSA key pasted with literal \\n as well", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "sec1", format: "pem" }).toString().replace(/\n/g, "\\n");
    vi.stubEnv("CDP_API_KEY_SECRET", pem);
    const seen = vi.fn<typeof fetch>(async () => new Response("{}", { status: 400 }));
    vi.stubGlobal("fetch", seen);
    await failure(getCheckout("abc"));
    const headers = seen.mock.calls[0][1]?.headers as Record<string, string>;
    const [head, claims, signature] = headers.Authorization.replace("Bearer ", "").split(".");
    expect(JSON.parse(Buffer.from(head, "base64url").toString()).alg).toBe("ES256");
    const key = { key: publicKey, dsaEncoding: "ieee-p1363" } as const;
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, "base64url"))).toBe(true);
  });
});

describe("webhook signature", () => {
  let id: string;
  beforeAll(() => {
    id = "0".repeat(24);
    mock.checkouts.set(id, { id, status: "ACTIVE", amount: "5.00", currency: "USDC", description: "café ☕" });
  });
  const check = (d: { body: string; headers: Record<string, string> }) =>
    verifyCoinbaseSignature(Buffer.from(d.body), new Headers(d.headers));
  const delivery = (opts = {}) => mock.delivery(id, "checkout.payment.success", opts);

  it("accepts a genuine delivery", () => {
    expect(check(delivery())).toBe(true);
  });

  // The verification function Coinbase publishes, condensed. If it and ours agree on what
  // the mock signs, the mock is not merely agreeing with our own reading of the docs.
  it("agrees with the verifier in Coinbase's documentation", () => {
    const { body, headers } = delivery();
    const parts = headers["x-webhook-signature"].split(",");
    const field = (n: string) => parts.find((e) => e.startsWith(`${n}=`))!.split("=")[1];
    const values = field("h").split(" ").map((name) => headers[name] || "").join(".");
    const signed = `${field("t")}.${field("h")}.${values}.${body}`;
    const expected = createHmac("sha256", mock.webhookSecret).update(signed, "utf8").digest("hex");
    expect(timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(field("v1"), "hex"))).toBe(true);
    expect(check({ body, headers })).toBe(true);
  });

  it("rejects a changed body, a changed signed header and a wrong secret", () => {
    const d = delivery();
    expect(check({ ...d, body: d.body.replace("5.00", "500.00") })).toBe(false);
    expect(check({ ...d, body: `${d.body} ` })).toBe(false);
    expect(check({ ...d, headers: { ...d.headers, "x-event-type": "checkout.payment.failed" } })).toBe(false);
    expect(check(delivery({ secret: "someone-else" }))).toBe(false);
  });

  it("rejects a delivery outside the five-minute window, in either direction", () => {
    expect(check(delivery({ at: Date.now() - 4 * 60_000 }))).toBe(true);
    expect(check(delivery({ at: Date.now() - 6 * 60_000 }))).toBe(false);
    expect(check(delivery({ at: Date.now() + 6 * 60_000 }))).toBe(false);
  });

  it("rejects everything while the secret is unset, even what is signed with an empty one", () => {
    for (const unset of [undefined, ""]) {
      vi.stubEnv("COINBASE_WEBHOOK_SECRET", unset);
      expect(check(delivery())).toBe(false);
      expect(check(delivery({ secret: "" }))).toBe(false);
    }
  });

  it("rejects malformed headers without throwing", () => {
    const { body, headers } = delivery();
    const now = Math.floor(Date.now() / 1000);
    const zeros = "0".repeat(64);
    for (const signature of [
      "", ",,,", "t=,h=,v1=", `t=${now},v1=${zeros}`, `t=${now},h=content-type,v1=abc`,
      `t=${now},h=bad(name),v1=${zeros}`, `t=NaN,h=content-type,v1=${zeros}`,
    ]) {
      expect([signature, check({ body, headers: { ...headers, "x-webhook-signature": signature } })]).toEqual([signature, false]);
    }
    expect(verifyCoinbaseSignature(Buffer.from(body), new Headers())).toBe(false);
  });
});
