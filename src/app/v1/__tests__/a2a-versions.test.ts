import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// An agent speaks A2A 0.3 or 1.0. Which one must make no difference to our callers or to
// what they are charged. The routes and the translation run for real; the agent here is as
// strict as the official SDK's servers: it refuses the other version's requests.
const stubs = vi.hoisted(() => ({ settled: vi.fn(), a2aVersion: "V0_3" }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      findFirst: async ({ select }: { select: Record<string, boolean> }) => ({
        id: "a1",
        endpointUrl: "https://agent.example",
        pricingModel: "PER_CALL",
        unitPriceUsd: 0.02,
        // Only what the route asks for: forgetting to select the version must fail here.
        ...(select.a2aVersion ? { a2aVersion: stubs.a2aVersion } : {}),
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
  reserveCredit: async () => ({ ok: true, holdId: "hold-1" }),
  debitInvocation: stubs.settled,
  meterInvocation: stubs.settled,
  startInvocation: async () => "inv",
  settleInvocation: (_id: string, input: unknown) => stubs.settled(input),
}));

import { POST as message } from "../agents/[slug]/message/route";
import { POST as stream } from "../agents/[slug]/stream/route";
import { POST as chat } from "../chat/completions/route";

type Version = "V0_3" | "V1_0";
const ids = { taskId: "t1", contextId: "c1" };
const STATES = { completed: "TASK_STATE_COMPLETED", failed: "TASK_STATE_FAILED", "input-required": "TASK_STATE_INPUT_REQUIRED" };
type State = keyof typeof STATES;

const results: Record<Version, (state: State) => { whole: unknown; events: unknown[] }> = {
  V0_3: (state) => {
    const artifact = { artifactId: "x", parts: [{ kind: "text", text: "It is " }, { kind: "file", file: { bytes: "aGk=" } }] };
    return {
      whole: { kind: "task", id: "t1", contextId: "c1", status: { state }, artifacts: [artifact] },
      events: [
        { kind: "task", id: "t1", contextId: "c1", status: { state: "submitted" } },
        { kind: "status-update", ...ids, status: { state: "working" }, final: false },
        { kind: "artifact-update", ...ids, artifact },
        { kind: "status-update", ...ids, status: { state }, final: state !== "input-required" },
      ],
    };
  },
  V1_0: (state) => {
    const artifact = { artifactId: "x", parts: [{ text: "It is " }, { raw: "aGk=" }] };
    return {
      whole: { task: { id: "t1", contextId: "c1", status: { state: STATES[state] }, artifacts: [artifact] } },
      events: [
        { task: { id: "t1", contextId: "c1", status: { state: "TASK_STATE_SUBMITTED" } } },
        { statusUpdate: { ...ids, status: { state: "TASK_STATE_WORKING" } } },
        { artifactUpdate: { ...ids, artifact } },
        { statusUpdate: { ...ids, status: { state: STATES[state] } } },
      ],
    };
  },
};

const received = vi.fn();

/** An agent that speaks one version and refuses the other. */
function agent(version: Version, state: State) {
  return async (_url: string, init: { headers: Record<string, string>; body: string }) => {
    const { id, method, params } = JSON.parse(init.body);
    received(params.message);
    const reply = (body: object) => Response.json({ jsonrpc: "2.0", id, ...body });
    if ((init.headers["A2A-Version"] ?? "0.3") !== (version === "V1_0" ? "1.0" : "0.3")) {
      return reply({ error: { code: -32009, message: "Version not supported" } });
    }
    if (!params.message.messageId) return reply({ error: { code: -32602, message: "messageId is required" } });
    const { whole, events } = results[version](state);
    if (method === (version === "V1_0" ? "SendMessage" : "message/send")) return reply({ result: whole });
    if (method !== (version === "V1_0" ? "SendStreamingMessage" : "message/stream")) {
      return reply({ error: { code: -32601, message: "Method not found" } });
    }
    const body = events.map((result) => `data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`).join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
}

const post = (body: unknown) => new NextRequest("https://takoapi.example/v1", { method: "POST", body: JSON.stringify(body) });
const params = { params: Promise.resolve({ slug: "demo" }) };
const messages = [
  { role: "system", content: "Be brief" },
  { role: "user", content: "hi" },
];
const routes = [
  { name: "message", call: () => message(post({ text: "hi" }), params) },
  { name: "stream", call: () => stream(post({ text: "hi" }), params) },
  { name: "chat", call: () => chat(post({ model: "demo", messages })) },
  { name: "chat stream", call: () => chat(post({ model: "demo", messages, stream: true })) },
];

beforeEach(() => {
  received.mockReset();
  stubs.settled.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"], now: 0 }); // `created` and latencies
});

async function answered(call: () => Promise<Response>, version: Version, state: State, stored = version) {
  stubs.a2aVersion = stored;
  stubs.settled.mockClear();
  vi.stubGlobal("fetch", vi.fn(agent(version, state)));
  const res = await call();
  const body = await res.text();
  expect(stubs.settled).toHaveBeenCalledTimes(1);
  return { status: res.status, type: res.headers.get("content-type"), body, metered: stubs.settled.mock.calls[0][0] };
}

describe.each(routes)("$name", ({ call }) => {
  it.each([
    ["completed", 0.02],
    ["failed", 0],
    ["input-required", 0],
  ] as const)("a %s task reads and costs the same from either version", async (state, billedUsd) => {
    const v03 = await answered(call, "V0_3", state);
    expect(v03.status).toBe(200);
    expect(v03.body).toContain("It is ");
    expect(v03.metered).toMatchObject({ billedUsd, taskState: state, errorCode: null, holdId: "hold-1" });
    expect(await answered(call, "V1_0", state)).toEqual(v03);
  });

  it("the wrong version is an error, and free", async () => {
    const { metered } = await answered(call, "V1_0", "completed", "V0_3");
    expect(metered).toMatchObject({ billedUsd: 0, holdId: "hold-1" });
    expect(metered.errorCode).toBeTruthy();
  });
});

it("sends a 1.0 agent file and data parts, and the task being continued", async () => {
  const parts = [{ text: "look" }, { kind: "file", file: { uri: "https://example.com/a.pdf", mimeType: "application/pdf" } }];
  await answered(() => message(post({ message: { messageId: "m1", parts }, taskId: "t1", contextId: "c1" }), params), "V1_0", "completed");
  expect(received).toHaveBeenCalledWith({
    messageId: "m1",
    role: "ROLE_USER",
    ...ids,
    parts: [{ text: "look" }, { url: "https://example.com/a.pdf", mediaType: "application/pdf" }],
  });
});

it("tells a 1.0 agent who said what in a chat", async () => {
  await answered(routes[2].call, "V1_0", "completed");
  expect(received.mock.calls[0][0].parts).toEqual([
    { text: "Be brief", metadata: { role: "system" } },
    { text: "hi", metadata: { role: "user" } },
  ]);
});
