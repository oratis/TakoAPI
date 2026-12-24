import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { db } from "@/lib/x402/__tests__/fakeDb";
import {
  FACILITATOR_URL,
  MockFacilitator,
  newBuyer,
  PAY_TO,
  paymentHeader,
  readHeader,
} from "@/lib/x402/__tests__/support";

// Pay-per-call, end to end through the real routes, the real x402 packages and an official
// x402 client. Replaced: the database (with one that enforces the claim's unique key), the
// API key lookup, the agent, and the facilitator's chain.

const stubs = vi.hoisted(() => ({ reserve: vi.fn(), key: vi.fn(), limit: vi.fn() }));

vi.mock("@/lib/prisma", () => import("@/lib/x402/__tests__/fakeDb"));
vi.mock("@/lib/apikey", async (original) => ({
  ...(await original<typeof import("@/lib/apikey")>()),
  authenticateApiKey: stubs.key,
}));
vi.mock("@/lib/ratelimit", async (original) => ({
  ...(await original<typeof import("@/lib/ratelimit")>()),
  checkRateLimit: stubs.limit,
}));
vi.mock("@/lib/billing", async (original) => ({
  ...(await original<typeof import("@/lib/billing")>()),
  reserveCredit: stubs.reserve,
}));

import { POST as chat } from "../chat/completions/route";
import { POST as message } from "../agents/[slug]/message/route";
import { POST as stream } from "../agents/[slug]/stream/route";

const facilitator = { current: new MockFacilitator() };
const agentCalls = vi.fn();
let buyer: ReturnType<typeof newBuyer>;

const task = (state: string) => ({
  jsonrpc: "2.0",
  id: 1,
  result: { kind: "task", status: { state }, artifacts: [{ parts: [{ kind: "text", text: "the agent's answer" }] }] },
});

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://attacker.example/v1", { method: "POST", body: JSON.stringify(body), headers });
const at = (slug: string) => ({ params: Promise.resolve({ slug }) });

const routes = [
  {
    name: "message",
    call: (headers?: Record<string, string>, slug = "demo") => message(request({ text: "hi" }, headers), at(slug)),
    send: (body: unknown, headers: Record<string, string>) => message(request(body, headers), at("demo")),
    resource: (slug: string) => `https://takoapi.example/v1/agents/${slug}/message`,
  },
  {
    name: "chat",
    call: (headers?: Record<string, string>, slug = "demo") =>
      chat(request({ model: slug, messages: [{ role: "user", content: "hi" }] }, headers)),
    send: (body: unknown, headers: Record<string, string>) => chat(request(body, headers)),
    resource: (slug: string) => `https://takoapi.example/v1/chat/completions?model=${slug}`,
  },
];

const KEY = { authorization: "Bearer tako_live_x" };
const payment = () => db.payments[0];

beforeEach(() => {
  db.reset();
  facilitator.current = new MockFacilitator();
  buyer = newBuyer();
  agentCalls.mockReset().mockImplementation(async () => Response.json(task("completed")));
  stubs.key.mockReset().mockImplementation(async (raw: string | null) => (raw === KEY.authorization ? { id: "key", userId: "caller", rateLimit: null } : null));
  stubs.limit.mockReset().mockResolvedValue({ ok: true });
  stubs.reserve.mockReset().mockResolvedValue({ ok: true, holdId: null });

  vi.stubEnv("X402_ENABLED", "true");
  vi.stubEnv("X402_PAY_TO", PAY_TO);
  vi.stubEnv("X402_NETWORK", undefined);
  vi.stubEnv("X402_FACILITATOR_URL", FACILITATOR_URL);
  vi.stubEnv("CDP_API_KEY_ID", undefined);
  vi.stubEnv("CDP_API_KEY_SECRET", undefined);
  vi.stubEnv("TAKO_COUNTRY_HEADER", undefined);
  vi.stubEnv("NEXTAUTH_URL", "https://takoapi.example");
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    if (!String(url).startsWith(FACILITATOR_URL)) return agentCalls(url, init);
    const answer = facilitator.current.handle(String(url), JSON.parse(String(init.body)), new Headers(init.headers));
    // A facilitator that never answers is cut off by the SDK's own timeout, through the signal.
    const aborted = new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    return Promise.race([answer, aborted]);
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
describe.each(routes)("$name", ({ call, send, resource }) => {
  const sign = async (slug = "demo") => paymentHeader(await buyer.pay(await call({}, slug)));

  it("describes itself in the 402 well enough to be called from that alone", async () => {
    const offer = await call();
    const { info, schema } = readHeader(offer, "PAYMENT-REQUIRED").extensions.bazaar;
    expect(z.fromJSONSchema(schema).safeParse(info).error).toBeUndefined();
    expect(z.fromJSONSchema(schema).safeParse({ input: { type: "http" } }).success).toBe(false);
    const payment = paymentHeader(await buyer.pay(offer));
    expect((await send(info.input.body, { "payment-signature": payment })).status).toBe(200);
    // Node refuses requests whose headers exceed 16 KB, and the client sends all this back.
    expect(payment.length).toBeLessThan(6_000);
  });

  it.each([
    [undefined, undefined],
    ["true", { bazaar: expect.objectContaining({ info: expect.anything() }) }],
  ])("gives the facilitator that description only when listing is %s", async (listing, extensions) => {
    vi.stubEnv("X402_BAZAAR_LISTING", listing);
    const signature = await sign();
    expect((await call({ "payment-signature": signature })).status).toBe(200);
    expect(facilitator.current.requests).toHaveLength(2);
    for (const { body } of facilitator.current.requests) {
      expect((body.paymentPayload as { extensions?: unknown }).extensions).toEqual(extensions);
    }
  });

  it("asks a keyless caller for the current price, and is paid by an x402 client", async () => {
    const offer = await call();
    expect(offer.status).toBe(402);
    expect(offer.headers.get("cache-control")).toBe("no-store");
    expect(readHeader(offer, "PAYMENT-REQUIRED")).toMatchObject({
      x402Version: 2,
      resource: { url: resource("demo") },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:84532",
          amount: "50000",
          asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
          payTo: PAY_TO,
          maxTimeoutSeconds: 120,
          extra: { name: "USDC", version: "2" },
        },
      ],
    });
    expect(agentCalls).not.toHaveBeenCalled();

    const paid = await buyer.pay(offer);
    const res = await call({ "payment-signature": paymentHeader(paid) });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("the agent's answer");
    const settlement = buyer.http.getPaymentSettleResponse((name) => res.headers.get(name));
    expect(settlement).toMatchObject({ success: true, network: "eip155:84532" });
    expect(payment()).toMatchObject({
      status: "SETTLED",
      payer: buyer.address.toLowerCase(),
      payTo: PAY_TO.toLowerCase(),
      txHash: settlement.transaction,
      agentId: "id-demo",
      userId: null,
      invocationId: "inv-0",
    });
    expect(db.invocations).toHaveLength(1);
    expect(db.invocations[0]).toMatchObject({ billedUsd: 0.05, status: 200, userId: null, apiKeyId: null });
    expect(db.ledger).toEqual([]);
    expect(stubs.reserve).not.toHaveBeenCalled();
  });

  it("runs the agent once for one payment sent ten times at once", async () => {
    const header = await sign();
    const answers = await Promise.all(Array.from({ length: 10 }, () => call({ "payment-signature": header })));
    expect(answers.map((r) => r.status).sort()).toEqual([200, ...Array(9).fill(409)]);
    expect(agentCalls).toHaveBeenCalledTimes(1);
    expect(facilitator.current.calls.settle).toBe(1);
    expect(db.payments).toHaveLength(1);
    // A 409 must not carry an offer: a client would sign it and pay a second time.
    for (const r of answers.filter((r) => r.status === 409)) expect(r.headers.get("PAYMENT-REQUIRED")).toBeNull();
  });

  it("does not ask for a new payment when this one was spent while it was being checked", async () => {
    const header = await sign();
    let first: Response | undefined;
    facilitator.current.duringVerify = async () => (first = await call({ "payment-signature": header }));
    const second = await call({ "payment-signature": header });
    expect(first!.status).toBe(200);
    expect(second.status).toBe(409);
    expect(second.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(await second.text()).toContain("charged once");
    expect(agentCalls).toHaveBeenCalledTimes(1);
  });

  it("recognises a used payment in another spelling, and does not ask for a new one", async () => {
    const signed = await buyer.pay(await call());
    expect((await call({ "payment-signature": paymentHeader(signed) })).status).toBe(200);
    const respelled = structuredClone(signed) as unknown as { payload: { authorization: Record<string, string> } };
    const a = respelled.payload.authorization;
    a.from = `0x${a.from.slice(2).toUpperCase()}`;
    a.nonce = `0x${a.nonce.slice(2).toUpperCase()}`;
    const again = await call({ "payment-signature": paymentHeader(respelled) });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("charged once");
    expect(agentCalls).toHaveBeenCalledTimes(1);
  });

  it.each(["failed", "input-required", "auth-required"])("does not settle a task that ends %s", async (state) => {
    const header = await sign();
    agentCalls.mockImplementation(async () => Response.json(task(state)));
    const res = await call({ "payment-signature": header });
    expect(res.status).toBe(200);
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeNull();
    expect(facilitator.current.calls.settle).toBe(0);
    expect(payment()).toMatchObject({ status: "VOID", settledAt: null, invocationId: "inv-0" });
    expect(db.invocations[0]).toMatchObject({ billedUsd: null, taskState: state });
  });

  it("does not settle when the agent cannot be reached", async () => {
    const header = await sign();
    agentCalls.mockRejectedValue(new Error("ECONNREFUSED"));
    expect((await call({ "payment-signature": header })).status).toBe(502);
    expect(facilitator.current.calls.settle).toBe(0);
    expect(payment().status).toBe("VOID");
  });

  it.each([
    ["refused", "insufficient_funds"],
    ["reverted", "settle_exact_failed_onchain"],
    ["not-our-account", "facilitator_refused_402"],
  ] as const)("withholds the answer when settlement is %s", async (mode, reason) => {
    const header = await sign();
    facilitator.current.settleModes = [mode];
    const res = await call({ "payment-signature": header });
    expect(res.status).toBe(402);
    expect(await res.text()).not.toContain("the agent's answer");
    expect(readHeader(res, "PAYMENT-RESPONSE")).toMatchObject({ success: false, errorReason: reason });
    expect(readHeader(res, "PAYMENT-REQUIRED").accepts).toHaveLength(1);
    expect(payment()).toMatchObject({ status: "FAILED", errorReason: reason });
    expect(db.invocations[0]).toMatchObject({ billedUsd: null, status: 402, errorCode: "PAYMENT_NOT_SETTLED" });
  });

  it("asks again once when a settlement is pending, then answers without asking for money", async () => {
    const header = await sign();
    facilitator.current.settleModes = ["pending"];
    const res = await call({ "payment-signature": header });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("the agent's answer");
    expect(facilitator.current.calls.settle).toBe(2);
    const [first, second] = facilitator.current.requests.filter((r) => r.path.endsWith("/settle"));
    expect(second.body).toEqual(first.body);
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(readHeader(res, "PAYMENT-RESPONSE")).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: payment().txHash,
    });
    expect(payment()).toMatchObject({ status: "PENDING", txHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
    expect(db.invocations[0]).toMatchObject({ billedUsd: null, status: 200 });
  });

  it("records the payment as settled when the retry confirms it", async () => {
    const header = await sign();
    facilitator.current.settleModes = ["pending", "ok"];
    const res = await call({ "payment-signature": header });
    expect(readHeader(res, "PAYMENT-RESPONSE")).toMatchObject({ success: true });
    expect(payment().status).toBe("SETTLED");
  });

  it("does not take a refused retry for a failed payment", async () => {
    const header = await sign();
    // What a facilitator says when the first attempt did go through: the nonce is spent.
    facilitator.current.settleModes = ["pending", "refused"];
    expect((await call({ "payment-signature": header })).status).toBe(200);
    expect(payment().status).toBe("PENDING");
  });

  it("believes a revert only of the transaction that was pending", async () => {
    // Another one reverts because the first went through. Asking for money now would be asking twice.
    const paid = await sign();
    facilitator.current.settleModes = ["pending", "resent"];
    const answered = await call({ "payment-signature": paid });
    expect(answered.status).toBe(200);
    expect(answered.headers.get("PAYMENT-REQUIRED")).toBeNull();
    const [first] = facilitator.current.spent.values();
    expect(db.payments[0]).toMatchObject({ status: "PENDING", txHash: first });

    const unpaid = await sign();
    facilitator.current.settleModes = ["pending", "reverted"];
    expect((await call({ "payment-signature": unpaid })).status).toBe(402);
    expect(db.payments[1]).toMatchObject({ status: "FAILED", errorReason: "settle_exact_failed_onchain" });
  });

  it("treats a settlement that gives no answer as possibly paid", async () => {
    const header = await sign();
    facilitator.current.settleModes = ["lands-then-hangs"];
    // The SDK's own deadline, only sooner: fake timers do not reach AbortSignal.timeout.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 25_000 ? 20 : ms));
    const res = await call({ "payment-signature": header });
    expect(deadline).toHaveBeenLastCalledWith(25_000);
    deadline.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("the agent's answer");
    expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeNull();
    expect(facilitator.current.calls.settle).toBe(1);
    expect(payment()).toMatchObject({ status: "PENDING", txHash: null, errorReason: "settle_outcome_unknown" });
  });

  it("leaves the payment claimed for the reconciler when the outcome cannot be written", async () => {
    const header = await sign();
    db.failInvocation = true;
    const res = await call({ "payment-signature": header });
    expect(res.status).toBe(200);
    expect(readHeader(res, "PAYMENT-RESPONSE")).toMatchObject({ success: true });
    expect(payment().status).toBe("CLAIMED");
  });

  describe("refuses, before the agent is called and without claiming anything,", () => {
    const refused = async (header: string, reason: string, verified = 0) => {
      const res = await call({ "payment-signature": header });
      expect(res.status).toBe(402);
      expect(readHeader(res, "PAYMENT-REQUIRED").error).toBe(reason);
      expect(facilitator.current.calls.verify).toBe(verified);
      expect(agentCalls).not.toHaveBeenCalled();
      expect(db.payments).toEqual([]);
    };
    const required = async () => readHeader(await call(), "PAYMENT-REQUIRED");

    it("a payment made for another agent", async () => {
      await refused(await sign("other"), "invalid_payment_requirements");
    });

    it("a payment signed before the price went up", async () => {
      const header = await sign();
      db.agent.unitPriceUsd = "0.06";
      await refused(header, "invalid_payment_requirements");
    });

    it("terms rewritten by the client to a lower price", async () => {
      const cheap = await required();
      cheap.accepts[0].amount = "20000";
      await refused(paymentHeader(await buyer.sign(cheap)), "invalid_payment_requirements");
    });

    it("our terms with a lower amount signed", async () => {
      const signed = await buyer.sign(await required(), { value: "1" });
      await refused(paymentHeader(signed), "invalid_exact_evm_payload_authorization_value");
    });

    it("another network", async () => {
      const mainnet = await required();
      mainnet.accepts[0].network = "eip155:8453";
      await refused(paymentHeader(await buyer.sign(mainnet)), "invalid_network");
    });

    it("our terms signed for another chain", async () => {
      const signed = await buyer.sign(await required(), { chainId: 8453 });
      await refused(paymentHeader(signed), "invalid_exact_evm_payload_signature", 1);
    });

    it("another recipient, whether in the terms or only in what is signed", async () => {
      const stranger = newBuyer().address;
      const redirected = await required();
      redirected.accepts[0].payTo = stranger;
      await refused(paymentHeader(await buyer.sign(redirected)), "invalid_payment_requirements");
      const signed = await buyer.sign(await required(), { to: stranger });
      await refused(paymentHeader(signed), "invalid_exact_evm_payload_recipient_mismatch");
    });

    it.each([
      ["expired", { validBefore: Math.floor(Date.now() / 1000) - 1 }, "valid_before"],
      ["about to expire during the call", { validBefore: Math.floor(Date.now() / 1000) + 40 }, "valid_before"],
      ["valid for days", { validBefore: Math.floor(Date.now() / 1000) + 86_400 }, "valid_before"],
      ["not valid yet", { validAfter: Math.floor(Date.now() / 1000) + 60 }, "valid_after"],
    ])("an authorization that is %s", async (_name, changes, field) => {
      const signed = await buyer.sign(await required(), changes);
      await refused(paymentHeader(signed), `invalid_exact_evm_payload_authorization_${field}`);
    });

    it("someone else's signature", async () => {
      const signed = (await buyer.sign(await required())) as unknown as { payload: { authorization: { from: string } } };
      signed.payload.authorization.from = newBuyer().address;
      await refused(paymentHeader(signed), "invalid_exact_evm_payload_signature", 1);
    });
  });

  it.each([
    ["not base64", "%%%"],
    ["not a payment", paymentHeader({ hello: "world" })],
    ["protocol version 1", paymentHeader({ x402Version: 1, scheme: "exact", payload: {} })],
  ])("answers 400 to a header that is %s", async (_name, header) => {
    expect((await call({ "payment-signature": header })).status).toBe(400);
    expect(facilitator.current.calls.verify).toBe(0);
    expect(agentCalls).not.toHaveBeenCalled();
  });

  it("answers 503, keeping the payment usable, when it cannot be verified", async () => {
    const header = await sign();
    facilitator.current.verifyDown = true;
    const down = await call({ "payment-signature": header });
    expect(down.status).toBe(503);
    expect(db.payments).toEqual([]);
    facilitator.current.verifyDown = false;
    expect((await call({ "payment-signature": header })).status).toBe(200);
  });

  it("limits by IP before anything else, and by payer once the payer is proven", async () => {
    const header = await sign();
    stubs.limit.mockReset().mockImplementation(async (_req, { key }: { key: string }) =>
      key.startsWith("x402-payer:") ? { ok: false, retryAfterMs: 5_000 } : { ok: true }
    );
    expect((await call({ "payment-signature": header })).status).toBe(429);
    expect(stubs.limit.mock.calls.map(([, config]) => [config.key, config.perIp])).toEqual([
      ["x402-ip", undefined],
      ["x402-verify", false],
      [`x402-payer:${buyer.address.toLowerCase()}`, false],
    ]);
    expect(facilitator.current.calls.verify).toBe(1);
    expect(db.payments).toEqual([]);

    stubs.limit.mockReset().mockResolvedValue({ ok: false, retryAfterMs: 5_000 });
    expect((await call({ "payment-signature": header })).status).toBe(429);
    expect(facilitator.current.calls.verify).toBe(1);
  });

  it("checks no more payments with the facilitator than its limit allows", async () => {
    const header = await sign();
    stubs.limit.mockReset().mockImplementation(async (_req, { key }: { key: string }) =>
      key === "x402-verify" ? { ok: false, retryAfterMs: 5_000 } : { ok: true }
    );
    const res = await call({ "payment-signature": header });
    expect([res.status, res.headers.get("retry-after")]).toEqual([429, "5"]);
    expect(facilitator.current.calls.verify).toBe(0);
    expect(db.payments).toEqual([]);
  });

  it("stops running the agent for an address that does not pay", async () => {
    facilitator.current.settleModes = ["refused"];
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await call({ "payment-signature": await sign() })).status);
    expect(statuses).toEqual([402, 402, 402, 402, 402, 429, 429]);
    expect(agentCalls).toHaveBeenCalledTimes(5);
    expect(db.payments).toHaveLength(5);

    buyer = newBuyer(); // somebody else is not affected, nor anybody whom our own account let down
    facilitator.current.settleModes = ["not-our-account"];
    for (let i = 0; i < 6; i++) expect((await call({ "payment-signature": await sign() })).status).toBe(402);
    facilitator.current.settleModes = ["ok"];
    expect((await call({ "payment-signature": await sign() })).status).toBe(200);
  });

  it("records the account of a caller who sends a key as well, and leaves their credit alone", async () => {
    const res = await call({ ...KEY, "payment-signature": await sign() });
    expect(res.status).toBe(200);
    expect(stubs.reserve).not.toHaveBeenCalled();
    expect(db.ledger).toEqual([]);
    expect(payment()).toMatchObject({ status: "SETTLED", userId: "caller" });
    expect(db.invocations[0]).toMatchObject({ userId: "caller", apiKeyId: "key", billedUsd: 0.05 });
  });

  it("adds the offer to the insufficient-credit answer and changes nothing else in it", async () => {
    const refusal = { ok: false, reason: "insufficient_credit", balanceUsd: 0, heldUsd: 0, requiredUsd: 0.05, floorUsd: 0 };
    stubs.reserve.mockResolvedValue(refusal);
    const on = await call(KEY);
    vi.stubEnv("X402_ENABLED", undefined);
    const off = await call(KEY);
    expect([on.status, off.status]).toEqual([402, 402]);
    expect(await on.json()).toEqual(await off.json());
    expect(readHeader(on, "PAYMENT-REQUIRED").accepts[0].amount).toBe("50000");
    expect(off.headers.get("PAYMENT-REQUIRED")).toBeNull();
  });

  it("still charges credit to a caller with a key and no payment", async () => {
    expect((await call(KEY)).status).toBe(200);
    expect(stubs.reserve).toHaveBeenCalledTimes(1);
    expect(db.ledger).toHaveLength(1);
    expect(db.payments).toEqual([]);
  });

  it("answers 401, not 402, to a key that does not work", async () => {
    expect((await call({ authorization: "Bearer tako_live_revoked" })).status).toBe(401);
  });

  it.each([
    ["is free", { pricingModel: "FREE", unitPriceUsd: null }],
    ["has no price", { unitPriceUsd: null }],
    ["is priced per token", { pricingModel: "PER_TOKEN" }],
    ["costs less than $0.02", { unitPriceUsd: "0.019999" }],
    ["costs more than $1.00", { unitPriceUsd: "1.000001" }],
    ["has no endpoint", { endpointUrl: null }],
  ])("answers 401 to a keyless caller, paying or not, when the agent %s", async (_name, changes) => {
    const header = await sign();
    Object.assign(db.agent, changes);
    for (const headers of [{}, { "payment-signature": header }] as Record<string, string>[]) {
      const res = await call(headers);
      expect(res.status).toBe(401);
      expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
    }
    expect(agentCalls).not.toHaveBeenCalled();
  });

  it.each([
    ["is off", { X402_ENABLED: undefined }],
    ["is explicitly off", { X402_ENABLED: "false" }],
    ["has no recipient", { X402_PAY_TO: undefined }],
    ["has a mistyped recipient", { X402_PAY_TO: PAY_TO.replace("Bc6", "bC6") }],
    ["would use the public facilitator on mainnet", { X402_NETWORK: "eip155:8453", X402_FACILITATOR_URL: undefined }],
    ["would use a test facilitator on mainnet", { X402_NETWORK: "eip155:8453", CDP_API_KEY_ID: "k", CDP_API_KEY_SECRET: "s" }],
    ["is not allowed where the caller is", { TAKO_COUNTRY_HEADER: "x-country" }],
  ])("behaves as if x402 did not exist when it %s", async (_name, env) => {
    const header = await sign();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    for (const headers of [{}, { "payment-signature": header }] as Record<string, string>[]) {
      const res = await call({ "x-country": "CN", ...headers });
      expect(res.status).toBe(401);
      expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
    }
    expect((await call({ ...KEY, "x-country": "CN", "payment-signature": header })).status).toBe(200);
    expect(stubs.reserve).toHaveBeenCalledTimes(1);
    expect(facilitator.current.calls).toEqual({ verify: 0, settle: 0 });
    expect(db.payments).toEqual([]);
  });
});

it("quotes a price without a valid body, but validates the body before a payment is used up", async () => {
  const offer = await message(request({}), at("demo"));
  expect(offer.status).toBe(402);
  const header = paymentHeader(await buyer.pay(offer));
  expect((await message(request({}, { "payment-signature": header }), at("demo"))).status).toBe(400);
  expect(facilitator.current.calls.verify).toBe(0);
  expect(db.payments).toEqual([]);
});

describe("streaming", () => {
  const calls = {
    stream: (headers?: Record<string, string>) => stream(request({ text: "hi" }, headers), at("demo")),
    "chat stream": (headers?: Record<string, string>) =>
      chat(request({ model: "demo", stream: true, messages: [{ role: "user", content: "hi" }] }, headers)),
  };
  it.each(Object.entries(calls))("%s points a would-be payer elsewhere, without an offer to sign", async (_name, call) => {
    const header = paymentHeader(await buyer.pay(await message(request({ text: "hi" }), at("demo"))));
    for (const headers of [{}, { "payment-signature": header }, { ...KEY, "payment-signature": header }] as Record<string, string>[]) {
      const res = await call(headers);
      expect(res.status).toBe(402);
      expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
      expect(await res.text()).toContain("/v1/agents/demo/message");
    }
    expect(agentCalls).not.toHaveBeenCalled();
    vi.stubEnv("X402_ENABLED", undefined);
    expect((await call()).status).toBe(401);
  });
});

it("does not settle a completion without text, but does settle an accepted task on the A2A route", async () => {
  agentCalls.mockImplementation(async () =>
    Response.json({ jsonrpc: "2.0", id: 1, result: { kind: "task", id: "t1", status: { state: "working" } } })
  );
  const [a2a, openai] = routes;
  const pay = async (route: (typeof routes)[number]) =>
    route.call({ "payment-signature": paymentHeader(await buyer.pay(await route.call())) });

  expect((await pay(openai)).status).toBe(502);
  expect(facilitator.current.calls.settle).toBe(0);
  expect(payment()).toMatchObject({ status: "VOID" });
  expect(db.invocations[0]).toMatchObject({ billedUsd: null, errorCode: "UPSTREAM_EMPTY_REPLY" });

  // There the caller gets the task and its id, and can ask for the result later.
  expect((await pay(a2a)).status).toBe(200);
  expect(db.payments[1]).toMatchObject({ status: "SETTLED" });
});
