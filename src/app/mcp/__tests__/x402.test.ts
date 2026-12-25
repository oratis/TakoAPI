import type { PaymentRequired } from "@x402/core/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/x402/__tests__/fakeDb";
import { FACILITATOR_URL, MockFacilitator, newBuyer, PAY_TO } from "@/lib/x402/__tests__/support";

// Paying through the MCP server: its real route calls the real gateway route, and the buyer
// is an official x402 client that only ever sees the tool results.

const stubs = vi.hoisted(() => ({ reserve: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/prisma", () => import("@/lib/x402/__tests__/fakeDb"));
vi.mock("@/lib/apikey", async (original) => ({
  ...(await original<typeof import("@/lib/apikey")>()),
  authenticateApiKey: async (raw: string | null) =>
    raw === "Bearer tako_live_x" ? { id: "key", userId: "caller", rateLimit: null } : null,
}));
vi.mock("@/lib/ratelimit", async (original) => ({
  ...(await original<typeof import("@/lib/ratelimit")>()),
  checkRateLimit: stubs.limit,
}));
vi.mock("@/lib/billing", async (original) => ({
  ...(await original<typeof import("@/lib/billing")>()),
  reserveCredit: stubs.reserve,
}));

import { extractClientIp } from "@/lib/clientIp";
import { TAKOAPI_ORIGIN } from "@/lib/mcp/tools";
import { POST as gateway } from "../../v1/agents/[slug]/message/route";
import { POST as mcp } from "../route";

const KEY = { authorization: "Bearer tako_live_x" };
const agentCalls = vi.fn();
const gatewayCalls = vi.fn();
/** The address our own server calls the gateway from. */
const EGRESS_IP = "34.96.0.1";
let facilitator: MockFacilitator;
let buyer: ReturnType<typeof newBuyer>;

type Result = {
  isError?: boolean;
  structuredContent?: PaymentRequired;
  content: Array<{ type: string; text: string }>;
  _meta?: Record<string, unknown>;
};

const rpc = async (method: string, params: unknown, headers: Record<string, string> = {}) => {
  const res = await mcp(
    new NextRequest("https://takoapi.example/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      headers: { "x-country": "DE", "x-forwarded-for": "203.0.113.7", ...headers },
    })
  );
  return (await res.json()).result;
};
const invoke = (payment?: unknown, headers?: Record<string, string>, slug = "demo"): Promise<Result> =>
  rpc(
    "tools/call",
    {
      name: "invoke_agent",
      arguments: { slug, text: "hi" },
      ...(payment !== undefined && { _meta: { "x402/payment": payment } }),
    },
    headers
  );
const pay = async (terms: Result) => buyer.http.createPaymentPayload(terms.structuredContent!);

const task = (state: string) => ({
  jsonrpc: "2.0",
  id: 1,
  result: { kind: "task", status: { state }, artifacts: [{ parts: [{ kind: "text", text: "the agent's answer" }] }] },
});

beforeEach(() => {
  db.reset();
  facilitator = new MockFacilitator();
  buyer = newBuyer();
  agentCalls.mockReset().mockImplementation(async () => Response.json(task("completed")));
  gatewayCalls.mockReset();
  stubs.limit.mockReset().mockResolvedValue({ ok: true });
  stubs.reserve.mockReset().mockResolvedValue({ ok: true, holdId: null });
  vi.stubEnv("X402_ENABLED", "true");
  vi.stubEnv("X402_PAY_TO", PAY_TO);
  vi.stubEnv("X402_NETWORK", undefined);
  vi.stubEnv("X402_FACILITATOR_URL", FACILITATOR_URL);
  vi.stubEnv("TAKO_COUNTRY_HEADER", "x-country");
  vi.stubEnv("NEXTAUTH_URL", "https://takoapi.example");
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith(FACILITATOR_URL)) {
      return facilitator.handle(url, JSON.parse(String(init.body)), new Headers(init.headers));
    }
    const slug = url.startsWith(TAKOAPI_ORIGIN) && /\/v1\/agents\/([^/]+)\/message$/.exec(url)?.[1];
    if (!slug) return agentCalls(url, init);
    const lost = await gatewayCalls(new Headers(init.headers));
    if (lost) return lost;
    const headers = new Headers(init.headers);
    // As the proxy does: it says where *this* request comes from, our own server.
    headers.set("x-country", "US");
    headers.append("x-forwarded-for", EGRESS_IP);
    return gateway(new NextRequest(url, { method: "POST", body: String(init.body), headers }), {
      params: Promise.resolve({ slug }),
    });
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("invoke_agent paid with x402", () => {
  it("returns the terms, then runs the agent for the payment they ask for", async () => {
    const terms = await invoke();
    expect(terms.isError).toBe(true);
    expect(terms.structuredContent).toMatchObject({
      x402Version: 2,
      error: expect.stringContaining("costs $0.05 per call"),
      resource: { url: "https://takoapi.example/v1/agents/demo/message" },
      accepts: [{ scheme: "exact", network: "eip155:84532", amount: "50000", payTo: PAY_TO }],
    });
    // The transport asks for the same object in both places.
    expect(terms.content).toEqual([{ type: "text", text: JSON.stringify(terms.structuredContent) }]);
    expect(agentCalls).not.toHaveBeenCalled();

    const paid = await invoke(await pay(terms));
    expect(paid.isError).toBeUndefined();
    expect(paid.content[0].text).toContain("the agent's answer");
    expect(paid._meta).toEqual({
      "x402/payment-response": {
        success: true,
        transaction: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        network: "eip155:84532",
        payer: buyer.address.toLowerCase(),
      },
    });
    expect(db.payments).toMatchObject([{ status: "SETTLED", userId: null }]);
    expect(db.ledger).toEqual([]);
  });

  it("offers it to a key without enough credit, with the balance in words", async () => {
    stubs.reserve.mockResolvedValue({
      ok: false,
      reason: "insufficient_credit",
      balanceUsd: 0.01,
      heldUsd: 0,
      requiredUsd: 0.05,
    });
    const terms = await invoke(undefined, KEY);
    expect(terms.structuredContent!.error).toMatch(/your balance is \$0\.01/);
    expect((await invoke(await pay(terms), KEY)).content[0].text).toContain("the agent's answer");
    expect(db.payments).toMatchObject([{ status: "SETTLED", userId: "caller" }]);
  });

  it("does not hand over the answer when the settlement fails", async () => {
    facilitator.settleModes = ["refused"];
    const res = await invoke(await pay(await invoke()));
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({ x402Version: 2, error: "insufficient_funds" });
    expect(res.content).toEqual([{ type: "text", text: JSON.stringify(res.structuredContent) }]);
    expect(res._meta).toMatchObject({ "x402/payment-response": { success: false, errorReason: "insufficient_funds" } });
    expect(JSON.stringify(res)).not.toContain("the agent's answer");
  });

  it("hands over the answer when the settlement is pending, and does not ask again", async () => {
    facilitator.settleModes = ["pending"];
    const res = await invoke(await pay(await invoke()));
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toBeUndefined();
    expect(res.content[0].text).toContain("the agent's answer");
    expect(res._meta).toMatchObject({ "x402/payment-response": { errorReason: "settlement_pending" } });
  });

  it("does not run the agent twice for one payment, nor invite a second one", async () => {
    const payment = await pay(await invoke());
    await invoke(payment);
    const again = await invoke(payment);
    expect(again.isError).toBe(true);
    expect(again.structuredContent).toBeUndefined();
    expect(again.content[0].text).toMatch(/HTTP 409.*already used/);
    expect(agentCalls).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the connection drops", () => Promise.reject(new Error("socket hang up"))],
    ["a proxy answers instead of the gateway", async () => new Response("<h1>504</h1>", { status: 504, headers: { "content-type": "text/html" } })],
  ])("does not suggest that nothing was paid when %s", async (_name, lost) => {
    const payment = await pay(await invoke());
    gatewayCalls.mockImplementationOnce(lost);
    const res = await invoke(payment);
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toBeUndefined();
    expect(res.content[0].text).toMatch(/may still go through.*same payment/);
    gatewayCalls.mockImplementationOnce(lost);
    expect((await invoke()).content[0].text).toMatch(/^(Could not reach the TakoAPI gateway: Error: socket hang up|Gateway → HTTP 504: <h1>504<\/h1>)$/);
  });

  it("does not charge for a task that failed", async () => {
    agentCalls.mockImplementation(async () => Response.json(task("failed")));
    const res = await invoke(await pay(await invoke()));
    expect(res.content[0].text).toContain("failed");
    expect(res._meta).toBeUndefined();
    expect(facilitator.calls.settle).toBe(0);
    expect(db.payments).toMatchObject([{ status: "VOID" }]);
  });

  it.each([["not an object"], [{ x402Version: 2 }], [["a"]], [7]])("refuses %j as a payment", async (payment) => {
    const res = await invoke(payment);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/HTTP 400.*Invalid payment/);
    expect(agentCalls).not.toHaveBeenCalled();
  });

  it("tells a caller without a key to get one for an agent that is not sold per call", async () => {
    db.agent.pricingModel = "FREE";
    const res = await invoke();
    expect(res).toEqual({ isError: true, content: [{ type: "text", text: expect.stringContaining("needs your TakoAPI key") }] });
  });

  it("tells the gateway who is calling, so that callers do not share one rate limit", async () => {
    const limitedAs = () => extractClientIp(stubs.limit.mock.calls.find(([, { key }]) => key === "x402-ip")![0]);
    await invoke(undefined, { "x-forwarded-for": "192.0.2.77, 203.0.113.7" });
    expect(limitedAs()).toBe("203.0.113.7");

    // Without a secret there is nothing to sign with. The gateway then goes by the proxy.
    stubs.limit.mockClear();
    vi.stubEnv("NEXTAUTH_SECRET", "");
    await invoke();
    expect(limitedAs()).toBe(EGRESS_IP);
  });

  it("says in the tool description that it can be paid", async () => {
    const { tools } = await rpc("tools/list", {});
    expect(tools.find((t: { name: string }) => t.name === "invoke_agent").description).toContain("x402/payment");
  });
});

describe("in production, where the country comes from the caller's address", () => {
  const from = (address: string) => ({ "x-country": "US", "x-forwarded-for": `8.8.8.8, ${address}` });

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TAKO_COUNTRY_HEADER", undefined);
    vi.stubEnv("X402_NETWORK", "eip155:84532");
  });

  it("sells a call to somebody abroad", async () => {
    const abroad = from("2607:f8b0:4005:80a::200e");
    const paid = await invoke(await pay(await invoke(undefined, abroad)), abroad);
    expect(paid.isError).toBeUndefined();
    expect(paid.content[0].text).toContain("the agent's answer");
    expect(facilitator.calls.settle).toBe(1);
  });

  it.each([
    ["in mainland China", "114.114.114.114"],
    ["in mainland China, over IPv6", "240e:45c:1:2::3"],
    ["at an address that says nothing", "10.0.0.1"],
  ])("does not offer it to somebody %s", async (_where, address) => {
    const payment = await pay(await invoke(undefined, from("8.8.8.8")));
    gatewayCalls.mockClear();
    const refused = await invoke(payment, from(address));
    expect(refused.structuredContent).toBeUndefined();
    expect(refused.content[0].text).toContain("needs your TakoAPI key");
    expect(gatewayCalls).not.toHaveBeenCalled();
    expect(facilitator.calls.settle).toBe(0);
  });
});

describe.each([
  // The gateway would say yes to the first two: what it sees is our own server, in the US.
  ["where crypto is blocked", "true", { "x-country": "CN" }],
  ["where the country is unknown", "true", { "x-country": "" }],
  ["with x402 off", undefined, {}],
])("%s", (_where, enabled, where) => {
  it("is exactly what it was before x402", async () => {
    const headers = where as Record<string, string>;
    const payment = await pay(await invoke()); // got elsewhere, and valid
    vi.stubEnv("X402_ENABLED", enabled);
    gatewayCalls.mockReset();

    expect(await invoke(payment, headers)).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: `invoke_agent needs your TakoAPI key. Register this server with a header "Authorization: Bearer <TAKO_KEY>" — create a key at ${TAKOAPI_ORIGIN}/dashboard.`,
        },
      ],
    });
    expect(gatewayCalls).not.toHaveBeenCalled();

    expect(await invoke(payment, { ...headers, ...KEY })).toEqual({
      content: [{ type: "text", text: JSON.stringify(task("completed")) }],
    });
    expect([...gatewayCalls.mock.lastCall![0].keys()].sort()).toEqual(["authorization", "content-type"]);
    expect(facilitator.calls).toEqual({ verify: 0, settle: 0 });

    stubs.reserve.mockResolvedValue({ ok: false, reason: "insufficient_credit", balanceUsd: 0, heldUsd: 0, requiredUsd: 0.05 });
    const broke = await invoke(undefined, { ...headers, ...KEY });
    expect(broke.content[0].text).toMatch(/^Gateway → HTTP 402: \{"error":"Insufficient credit"/);
    expect(JSON.stringify(broke)).not.toMatch(/x402|USDC|structuredContent/);

    const { tools } = await rpc("tools/list", {}, headers);
    expect(JSON.stringify(tools)).not.toContain("x402");
  });
});
