import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PAY_TO, readHeader } from "@/lib/x402/__tests__/support";

// Agents that charge their callers themselves: the payment goes through us untouched, and we
// neither charge nor record one. `x402Payment` is missing from the database on purpose, so
// anything that tried to record a payment would fail the call.

const db = vi.hoisted(() => ({ agent: {} as Record<string, unknown> }));
const stubs = vi.hoisted(() => ({ reserve: vi.fn(), debit: vi.fn(), meter: vi.fn(), settle: vi.fn(), key: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { agent: { findFirst: async () => db.agent } } }));
vi.mock("@/lib/apikey", () => ({
  authenticateApiKey: stubs.key,
  gatewayRateLimit: () => 120,
  newRpcId: () => "rpc-id",
}));
vi.mock("@/lib/ratelimit", () => ({ checkRateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/billing", async (original) => ({
  ...(await original<typeof import("@/lib/billing")>()),
  reserveCredit: stubs.reserve,
  debitInvocation: stubs.debit,
  meterInvocation: stubs.meter,
  startInvocation: async () => "inv",
  settleInvocation: (_id: string, input: unknown) => stubs.settle(input),
}));

import { POST as chat } from "../chat/completions/route";
import { POST as message } from "../agents/[slug]/message/route";
import { POST as stream } from "../agents/[slug]/stream/route";

const EXTENSION = "https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2";
const KEY = "Bearer tako_live_secret";
const params = { params: Promise.resolve({ slug: "demo" }) };
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://takoapi.example/v1", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { authorization: KEY, ...headers },
  });

const messages = [{ role: "user", content: "hi" }];
const routes = [
  { name: "message", call: (h?: Record<string, string>) => message(post({ text: "hi" }, h), params) },
  { name: "stream", call: (h?: Record<string, string>) => stream(post({ text: "hi" }, h), params) },
  { name: "chat", call: (h?: Record<string, string>) => chat(post({ model: "demo", messages }, h)) },
  { name: "chat stream", call: (h?: Record<string, string>) => chat(post({ model: "demo", messages, stream: true }, h)) },
];

const agentCalls = vi.fn();
/** What the agent was sent by the last call. */
const sent = () => {
  const init = agentCalls.mock.lastCall![1] as RequestInit;
  return { headers: new Headers(init.headers), message: JSON.parse(String(init.body)).params.message };
};
const task = (status: Record<string, unknown>) => ({ jsonrpc: "2.0", id: 1, result: { kind: "task", id: "t1", status } });
/** The agent's answer, as a stream if that is what it was asked for. */
const reply = (body: unknown, headers: Record<string, string> = {}) =>
  agentCalls.mockImplementation(async (_url: string, init: RequestInit) =>
    String(new Headers(init.headers).get("accept")).includes("event-stream")
      ? new Response(`data: ${JSON.stringify(body)}\n\n`, { headers: { "content-type": "text/event-stream", ...headers } })
      : Response.json(body, { headers })
  );
const billed = () =>
  [stubs.debit, stubs.meter, stubs.settle].flatMap((stub) => stub.mock.calls.map(([input]) => input.billedUsd));

beforeEach(() => {
  // The price is left over from before the agent started charging for itself.
  db.agent = {
    id: "a1",
    slug: "demo",
    endpointUrl: "https://agent.example/a2a",
    pricingModel: "PER_CALL",
    unitPriceUsd: "0.05",
    paymentMode: "UPSTREAM_X402",
  };
  for (const stub of Object.values(stubs)) stub.mockReset();
  stubs.reserve.mockResolvedValue({ ok: true, holdId: null });
  stubs.key.mockImplementation(async (raw: string | null) => (raw === KEY ? { id: "key", userId: "caller" } : null));
  agentCalls.mockReset();
  reply(task({ state: "completed" }));
  vi.stubGlobal("fetch", agentCalls);
  vi.stubEnv("X402_ENABLED", "true");
  vi.stubEnv("X402_PAY_TO", PAY_TO);
  vi.stubEnv("X402_NETWORK", undefined);
  vi.stubEnv("X402_FACILITATOR_URL", undefined);
  vi.stubEnv("TAKO_COUNTRY_HEADER", "x-country");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

const FROM_DE = { "x-country": "DE" };
const PAYING = {
  ...FROM_DE,
  "payment-signature": "c2lnbmVk",
  "x-payment": "djE=",
  "x-a2a-extensions": EXTENSION,
  "x-api-key": "tako_live_secret",
  cookie: "session=1",
};

describe.each(routes)("$name", ({ call }) => {
  it("relays the payment both ways, without the caller's key, and charges nothing", async () => {
    reply(task({ state: "completed" }), {
      "payment-response": "cGFpZA==",
      "x-a2a-extensions": EXTENSION,
      "set-cookie": "tracking=1",
    });
    const res = await call(PAYING);
    await res.text();
    expect(res.status).toBe(200);

    const { headers } = sent();
    expect(headers.get("payment-signature")).toBe("c2lnbmVk");
    expect(headers.get("x-payment")).toBe("djE=");
    expect(headers.get("x-a2a-extensions")).toBe(EXTENSION);
    expect([...headers.keys()].sort()).toEqual([
      "accept",
      "content-type",
      "payment-signature",
      "x-a2a-extensions",
      "x-payment",
    ]);
    expect(JSON.stringify(agentCalls.mock.calls)).not.toContain("tako_live_secret");

    expect(res.headers.get("payment-response")).toBe("cGFpZA==");
    expect(res.headers.get("x-a2a-extensions")).toBe(EXTENSION);
    expect(res.headers.get("set-cookie")).toBeNull();

    expect(stubs.reserve).toHaveBeenCalledWith("caller", "FREE", null, expect.any(Number));
    expect(billed()).toEqual([0]);
  });

  it("hands the agent's own 402 to the caller", async () => {
    const terms = { x402Version: 2, accepts: [{ payTo: "0xagent" }] };
    const header = Buffer.from(JSON.stringify(terms)).toString("base64");
    // v2 leaves the body open, and the reference server sends an empty object or nothing.
    agentCalls.mockImplementation(async () => new Response(null, { status: 402, headers: { "payment-required": header } }));
    const res = await call(FROM_DE);
    expect(res.status).toBe(402);
    expect(readHeader(res, "PAYMENT-REQUIRED")).toEqual(terms);
    expect(await res.text()).toMatch(/charges its callers itself/);
    expect(billed()).toEqual([0]);
  });

  it("still needs a key, and offers no payment to us", async () => {
    const res = await call({ ...FROM_DE, authorization: "" });
    expect(res.status).toBe(401);
    expect(res.headers.get("payment-required")).toBeNull();
    expect(agentCalls).not.toHaveBeenCalled();
  });

  it.each([
    ["the caller is where crypto is blocked", () => {}, { ...PAYING, "x-country": "CN" }],
    ["the caller's country is unknown", () => {}, { ...PAYING, "x-country": "" }],
    ["x402 is off", () => vi.stubEnv("X402_ENABLED", undefined), PAYING],
    ["the agent is one we charge for", () => (db.agent.paymentMode = "PLATFORM"), { ...PAYING, "payment-signature": "" }],
  ])("relays no payment header when %s", async (_when, arrange, headers) => {
    arrange();
    reply(task({ state: "completed" }), { "payment-required": "eHh4", "payment-response": "eHh4" });
    const res = await call(headers as Record<string, string>);
    await res.text();
    expect(res.status).toBe(200);
    expect([...sent().headers.keys()].sort()).toEqual(["accept", "content-type"]);
    expect(res.headers.get("payment-required")).toBeNull();
    expect(res.headers.get("payment-response")).toBeNull();
  });
});

// a2a-x402 carries the payment in the task instead: the terms in the agent's message, the
// signed payment in the caller's next one, tied together by the task id.
describe("a payment in the A2A metadata", () => {
  const REQUIRED = { "x402.payment.status": "payment-required", "x402.payment.required": { x402Version: 1, accepts: [{}] } };
  const asked = task({ state: "input-required", message: { role: "agent", parts: [], metadata: REQUIRED } });
  const payment = {
    message: {
      taskId: "t1",
      parts: [{ kind: "text", text: "Here is the payment." }],
      metadata: { "x402.payment.status": "payment-submitted", "x402.payment.payload": { x402Version: 1 }, trace: "7" },
    },
  };
  const viaMessage = (h: Record<string, string>) => message(post(payment, h), params);
  const viaStream = (h: Record<string, string>) => stream(post(payment, h), params);

  it("reaches the caller, and the agent, unchanged", async () => {
    reply(asked);
    expect(await (await message(post({ text: "hi" }, FROM_DE), params)).json()).toEqual(asked);
    expect(billed()).toEqual([0]);
    await viaMessage(FROM_DE);
    expect(sent().message).toMatchObject(payment.message);
  });

  it("works for a stream too, which otherwise forwards text only", async () => {
    await (await viaStream(FROM_DE)).text();
    expect(sent().message).toMatchObject(payment.message);
    db.agent.paymentMode = "PLATFORM";
    agentCalls.mockClear();
    expect((await viaStream(FROM_DE)).status).toBe(400); // there is no text in it to forward
    expect(agentCalls).not.toHaveBeenCalled();
  });

  it("is held back where crypto is blocked, and only the payment is", async () => {
    await viaMessage({ "x-country": "CN" });
    expect(sent().message).toMatchObject({ taskId: "t1", metadata: { trace: "7" } });
    expect(JSON.stringify(sent().message)).not.toContain("x402");
  });

  it("is not touched while x402 is off", async () => {
    vi.stubEnv("X402_ENABLED", undefined);
    await viaMessage({ "x-country": "CN" });
    expect(sent().message).toMatchObject(payment.message);
  });

  it("goes both ways, and is held back, just the same with an agent that speaks A2A 1.0", async () => {
    db.agent.a2aVersion = "V1_0";
    const status = { state: "TASK_STATE_INPUT_REQUIRED", message: { role: "ROLE_AGENT", parts: [], metadata: REQUIRED } };
    reply({ jsonrpc: "2.0", id: 1, result: { task: { id: "t1", status } } });
    expect(await (await viaMessage(FROM_DE)).json()).toMatchObject(asked);
    expect(sent().message).toMatchObject({ taskId: "t1", metadata: payment.message.metadata });
    expect((await chat(post({ model: "demo", messages }, FROM_DE))).status).toBe(402);
    expect(billed()).toEqual([0, 0]);
    await viaMessage({ "x-country": "CN" });
    expect(sent().message).toMatchObject({ taskId: "t1", metadata: { trace: "7" } });
    expect(JSON.stringify(sent().message)).not.toContain("x402");
  });

  it("points an OpenAI client, which cannot see the terms, to the A2A route", async () => {
    reply(asked);
    const res = await chat(post({ model: "demo", messages }, FROM_DE));
    expect(res.status).toBe(402);
    const { error } = await res.json();
    expect(error).toMatchObject({ code: "payment_required", message: expect.stringContaining("/v1/agents/demo/message") });
  });
});

it("returns x402 v1 terms, which are in the body, as the agent wrote them", async () => {
  const terms = { x402Version: 1, error: "X-PAYMENT header is required", accepts: [{ payTo: "0xagent" }] };
  agentCalls.mockImplementation(async () => Response.json(terms, { status: 402 }));
  for (const call of [routes[0].call, routes[1].call]) {
    const res = await call(FROM_DE);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual(terms);
  }
});
