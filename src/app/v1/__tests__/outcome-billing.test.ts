import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Every way into the gateway must agree on what is billed and must always give the
// reservation back. The routes run for real, as does isBillableOutcome; only the
// database, the API key and the upstream agent are replaced.
const stubs = vi.hoisted(() => ({ reserve: vi.fn(), settled: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      findFirst: async () => ({
        id: "a1",
        endpointUrl: "https://agent.example",
        pricingModel: "PER_CALL",
        unitPriceUsd: 0.02,
      }),
    },
  },
}));
vi.mock("@/lib/apikey", () => ({
  authenticateApiKey: async () => ({ id: "key", userId: "caller" }),
  gatewayRateLimit: () => 120,
  newRpcId: () => "rpc-id",
}));
vi.mock("@/lib/ratelimit", () => ({ checkRateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/billing", async (original) => ({
  ...(await original<typeof import("@/lib/billing")>()),
  reserveCredit: stubs.reserve,
  debitInvocation: stubs.settled,
  meterInvocation: stubs.settled,
  startInvocation: async () => "inv",
  settleInvocation: (_id: string, input: unknown) => stubs.settled(input),
}));

import { POST as message } from "../agents/[slug]/message/route";
import { POST as stream } from "../agents/[slug]/stream/route";
import { POST as chat } from "../chat/completions/route";

const post = (body: unknown, signal?: AbortSignal) =>
  new NextRequest("https://takoapi.example/v1", {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });
const params = { params: Promise.resolve({ slug: "demo" }) };
const messages = [{ role: "user", content: "hi" }];

const task = (state: string) => ({ jsonrpc: "2.0", id: 1, result: { kind: "task", status: { state } } });
const json = (state: string) => Response.json(task(state));
// Streams pass through `working` first, so a route that kept the first state it saw fails.
// Each event is its own chunk, as on a real connection: a route that stops reading after a
// chunk with no text in it hangs here.
const sse = (state: string) => {
  const events = ["working", state].map((s) => `data: ${JSON.stringify(task(s))}\n\n`);
  const body = new ReadableStream({
    pull(controller) {
      const event = events.shift();
      if (event) controller.enqueue(new TextEncoder().encode(event));
      else controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
};

const routes = [
  { name: "message", call: () => message(post({ text: "hi" }), params), reply: json },
  { name: "stream", call: () => stream(post({ text: "hi" }), params), reply: sse },
  { name: "chat", call: () => chat(post({ model: "demo", messages })), reply: json },
  { name: "chat stream", call: () => chat(post({ model: "demo", messages, stream: true })), reply: sse },
];

beforeEach(() => {
  stubs.reserve.mockReset().mockResolvedValue({ ok: true, holdId: "hold-1" });
  stubs.settled.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe.each(routes)("$name", ({ call, reply }) => {
  it.each([
    ["completed", 0.02],
    ["failed", 0],
    ["rejected", 0],
    ["canceled", 0],
    ["input-required", 0],
    ["auth-required", 0],
  ])("task %s is billed %d and releases the hold", async (state, billedUsd) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(state)));
    await (await call()).text();
    expect(stubs.settled).toHaveBeenCalledTimes(1);
    expect(stubs.settled.mock.calls[0][0]).toMatchObject({
      billedUsd,
      taskState: state,
      holdId: "hold-1",
    });
  });

  it.each([
    ["is unreachable", () => Promise.reject(new Error("ECONNREFUSED"))],
    ["answers something that is not A2A", async () => new Response("<html>")],
  ])("releases the hold unbilled when the agent %s", async (_name, upstream) => {
    vi.stubGlobal("fetch", vi.fn(upstream));
    expect((await call()).status).toBe(502);
    expect(stubs.settled).toHaveBeenCalledTimes(1);
    expect(stubs.settled.mock.calls[0][0]).toMatchObject({ billedUsd: 0, holdId: "hold-1" });
  });

  it.each([
    [402, { ok: false, reason: "insufficient_credit", balanceUsd: 0.02, heldUsd: 0.02, requiredUsd: 0.02, floorUsd: 0 }],
    [503, { ok: false, reason: "credit_unavailable", requiredUsd: 0.02 }],
  ])("answers %d without contacting the agent when credit is refused", async (status, refusal) => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    stubs.reserve.mockResolvedValue(refusal);
    expect((await call()).status).toBe(status);
    expect(upstream).not.toHaveBeenCalled();
    expect(stubs.settled).not.toHaveBeenCalled();
  });
});

it.each([
  ["stream", (s: AbortSignal) => stream(post({ text: "hi" }, s), params)],
  ["chat stream", (s: AbortSignal) => chat(post({ model: "demo", messages, stream: true }, s))],
])("%s: a caller who leaves before reading anything is settled unbilled", async (_name, call) => {
  vi.stubGlobal("fetch", vi.fn(async () => sse("completed")));
  const caller = new AbortController();
  await call(caller.signal); // the body is never read, and never cancelled either
  expect(stubs.settled).not.toHaveBeenCalled();
  caller.abort();
  await vi.waitFor(() => expect(stubs.settled).toHaveBeenCalledTimes(1));
  expect(stubs.settled.mock.calls[0][0]).toMatchObject({
    status: 499,
    errorCode: "CLIENT_DISCONNECTED",
    billedUsd: 0,
    holdId: "hold-1",
  });
});

it.each([
  ["a null result", { jsonrpc: "2.0", id: 1, result: null }],
  ["an envelope that is not one", { status: "ok" }],
])("message: %s is passed on and not charged for", async (_name, reply) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(reply)));
  const res = await message(post({ text: "hi" }), params);
  expect(await res.json()).toEqual(reply);
  expect(stubs.settled.mock.calls[0][0]).toMatchObject({ billedUsd: 0, errorCode: "UPSTREAM_BAD_RESPONSE" });
});

it.each([
  ["stream", () => stream(post({ text: "hi" }), params)],
  ["chat stream", () => chat(post({ model: "demo", messages, stream: true }))],
])("%s: heartbeats alone are not an answer, in whatever form", async (_name, call) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(': ping\n\ndata: {"type":"ping"}\n\ndata: {"result":null}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } }))
  );
  await (await call()).text();
  expect(stubs.settled).toHaveBeenCalledTimes(1);
  expect(stubs.settled.mock.calls[0][0]).toMatchObject({ billedUsd: 0, errorCode: "NO_STREAM_CONTENT" });
});

it("stream: an answer too large to look into is still an answer", async () => {
  const event = { jsonrpc: "2.0", id: 1, result: { kind: "message", role: "agent", parts: [{ kind: "text", text: "x".repeat(200_000) }] } };
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  const chunks = Array.from({ length: Math.ceil(bytes.length / 16_384) }, (_, i) => bytes.slice(i * 16_384, (i + 1) * 16_384));
  const body = new ReadableStream({
    pull: (c) => (chunks.length ? c.enqueue(chunks.shift()!) : c.close()),
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })));
  expect(await (await stream(post({ text: "hi" }), params)).text()).toHaveLength(bytes.length);
  expect(stubs.settled.mock.calls[0][0]).toMatchObject({ billedUsd: 0.02, errorCode: null });
});

it("validates the body before reserving, so a 400 cannot strand a hold", async () => {
  expect((await message(post({}), params)).status).toBe(400);
  expect((await stream(post({}), params)).status).toBe(400);
  expect((await chat(post({ model: "demo", messages: [] }))).status).toBe(400);
  expect(stubs.reserve).not.toHaveBeenCalled();
});
