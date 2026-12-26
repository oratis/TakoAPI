import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/apikey", () => ({ newRpcId: () => "rpc-id" }));

import { a2aAnswer, a2aRequest, a2aStream } from "@/lib/a2a";

const FILE = { bytes: "aGk=", name: "a.txt", mimeType: "text/plain" };
const LINK = { uri: "https://example.com/x.png", mimeType: "image/png" };

describe("a2aRequest", () => {
  const message = {
    kind: "message",
    messageId: "m1",
    role: "user",
    taskId: "t1",
    contextId: "c1",
    metadata: { "x402.payment.status": "payment-submitted" },
    parts: [
      { kind: "text", text: "hi", metadata: { role: "system" } },
      { kind: "file", file: FILE },
      { kind: "file", file: LINK, metadata: { a: 1 } },
      { kind: "data", data: { n: 1 } },
    ],
  };
  const sent = (...args: Parameters<typeof a2aRequest>) => {
    const { headers, body } = a2aRequest(...args);
    return { headers, body: JSON.parse(body) };
  };

  it.each([
    ["send", "message/send", "application/json"],
    ["stream", "message/stream", "text/event-stream"],
  ] as const)("0.3 %s: the message as it is, and no version header", (call, method, accept) => {
    expect(sent("V0_3", call, message)).toEqual({
      headers: { "Content-Type": "application/json", Accept: accept },
      body: { jsonrpc: "2.0", id: "rpc-id", method, params: { message } },
    });
  });

  it.each([
    ["send", "SendMessage", "application/json"],
    ["stream", "SendStreamingMessage", "text/event-stream"],
  ] as const)("1.0 %s: method, header, role and parts change; the rest is kept", (call, method, accept) => {
    expect(sent("V1_0", call, message)).toEqual({
      headers: { "Content-Type": "application/json", Accept: accept, "A2A-Version": "1.0" },
      body: {
        jsonrpc: "2.0",
        id: "rpc-id",
        method,
        params: {
          message: {
            messageId: "m1",
            role: "ROLE_USER",
            taskId: "t1",
            contextId: "c1",
            metadata: { "x402.payment.status": "payment-submitted" },
            parts: [
              { text: "hi", metadata: { role: "system" } },
              { raw: "aGk=", filename: "a.txt", mediaType: "text/plain" },
              { url: "https://example.com/x.png", mediaType: "image/png", metadata: { a: 1 } },
              { data: { n: 1 } },
            ],
          },
        },
      },
    });
  });

  it("1.0: sends an agent's turn as the agent's", () => {
    expect(sent("V1_0", "send", { ...message, role: "agent" }).body.params.message.role).toBe("ROLE_AGENT");
  });
});

const envelope = (result: unknown) => ({ jsonrpc: "2.0", id: 1, result });

const TASK_V1 = {
  id: "t1",
  contextId: "c1",
  status: {
    state: "TASK_STATE_INPUT_REQUIRED",
    timestamp: "2026-12-25T00:00:00.000Z",
    message: {
      messageId: "m2",
      role: "ROLE_AGENT",
      parts: [{ text: "Which one?", mediaType: "text/plain" }],
      metadata: { "x402.payment.status": "payment-required" },
    },
  },
  artifacts: [
    {
      artifactId: "a1",
      name: "answer",
      parts: [
        { raw: "aGk=", filename: "a.txt", mediaType: "text/plain" },
        { url: "https://example.com/x.png", mediaType: "image/png", metadata: { a: 1 } },
        { data: { n: 1 }, mediaType: "application/json" },
        { data: [1, 2], metadata: { a: 1 } },
        { data: null },
      ],
    },
  ],
  history: [{ messageId: "m1", role: "ROLE_USER", parts: [{ text: "" }] }],
  metadata: { a: 1 },
};
const TASK_V03 = {
  kind: "task",
  id: "t1",
  contextId: "c1",
  status: {
    state: "input-required",
    timestamp: "2026-12-25T00:00:00.000Z",
    message: {
      kind: "message",
      messageId: "m2",
      role: "agent",
      parts: [{ kind: "text", text: "Which one?" }],
      metadata: { "x402.payment.status": "payment-required" },
    },
  },
  artifacts: [
    {
      artifactId: "a1",
      name: "answer",
      parts: [
        { kind: "file", file: FILE },
        { kind: "file", file: LINK, metadata: { a: 1 } },
        { kind: "data", data: { n: 1 } },
        { kind: "data", data: { value: [1, 2] }, metadata: { a: 1, data_part_compat: true } },
        { kind: "data", data: { value: null }, metadata: { data_part_compat: true } },
      ],
    },
  ],
  history: [{ kind: "message", messageId: "m1", role: "user", parts: [{ kind: "text", text: "" }] }],
  metadata: { a: 1 },
};

describe("a2aAnswer", () => {
  it("translates a 1.0 task, down to its parts", () => {
    expect(a2aAnswer("V1_0", envelope({ task: TASK_V1 }))).toEqual(envelope(TASK_V03));
  });

  it("translates a 1.0 message", () => {
    const message = { messageId: "m1", contextId: "c1", role: "ROLE_AGENT", parts: [{ text: "hi" }] };
    expect(a2aAnswer("V1_0", envelope({ message }))).toEqual(
      envelope({ kind: "message", messageId: "m1", contextId: "c1", role: "agent", parts: [{ kind: "text", text: "hi" }] })
    );
  });

  it.each([
    ["TASK_STATE_SUBMITTED", "submitted", false],
    ["TASK_STATE_WORKING", "working", false],
    ["TASK_STATE_INPUT_REQUIRED", "input-required", false],
    ["TASK_STATE_AUTH_REQUIRED", "auth-required", false],
    ["TASK_STATE_COMPLETED", "completed", true],
    ["TASK_STATE_FAILED", "failed", true],
    ["TASK_STATE_CANCELED", "canceled", true],
    ["TASK_STATE_REJECTED", "rejected", true],
    ["TASK_STATE_UNSPECIFIED", "unknown", false],
  ])("translates a status update: %s", (v1, v03, final) => {
    const ids = { taskId: "t1", contextId: "c1" };
    expect(a2aAnswer("V1_0", envelope({ statusUpdate: { ...ids, status: { state: v1 } } }))).toEqual(
      envelope({ kind: "status-update", ...ids, status: { state: v03 }, final })
    );
  });

  it("translates an artifact update", () => {
    const ids = { taskId: "t1", contextId: "c1", append: true, lastChunk: true };
    const update = { ...ids, artifact: { artifactId: "a1", parts: [{ text: "hi" }] } };
    expect(a2aAnswer("V1_0", envelope({ artifactUpdate: update }))).toEqual(
      envelope({ kind: "artifact-update", ...ids, artifact: { artifactId: "a1", parts: [{ kind: "text", text: "hi" }] } })
    );
  });

  it.each([
    ["an error", { jsonrpc: "2.0", id: 1, error: { code: -32009, message: "no", data: [{ reason: "VERSION_NOT_SUPPORTED" }] } }],
    ["a null result", envelope(null)],
    ["a result in 0.3 form", envelope(TASK_V03)],
    ["a result of no known kind", envelope({ ok: true })],
    ["a task that is not an object", envelope({ task: "t1" })],
    ["no JSON at all", null],
  ])("leaves %s of a 1.0 agent alone", (_what, answer) => {
    expect(a2aAnswer("V1_0", answer)).toBe(answer);
  });

  it("does not trip over parts and fields of the wrong shape", () => {
    const task = { status: "done", artifacts: [null, { parts: "x" }, { parts: [null, "x", { other: 1 }] }], history: null };
    expect(a2aAnswer("V1_0", envelope({ task }))).toEqual(envelope({ kind: "task", ...task }));
  });

  it("never touches the answer of a 0.3 agent", () => {
    const answer = envelope({ task: TASK_V1 });
    expect(a2aAnswer("V0_3", answer)).toBe(answer);
  });
});

describe("a2aStream", () => {
  const stream = (chunks: Uint8Array<ArrayBuffer>[]) =>
    new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    });
  const bytes = (text: string) => new TextEncoder().encode(text);
  const read = (body: ReadableStream<Uint8Array<ArrayBuffer>>) => new Response(body).text();
  const event = (result: unknown) => `data: ${JSON.stringify(envelope(result))}`;
  const V1 = event({ message: { role: "ROLE_AGENT", parts: [{ text: "héllo 世界" }] } });
  const V03 = event({ kind: "message", role: "agent", parts: [{ kind: "text", text: "héllo 世界" }] });

  it("gives back the very stream of a 0.3 agent", () => {
    const body = stream([]);
    expect(a2aStream("V0_3", body)).toBe(body);
  });

  it.each(["\n\n", "\r\n\r\n", "\r\r"])("translates each event, however the bytes are cut (%j)", async (end) => {
    const all = bytes(`: ping${end}${V1}${end}id: 7\nevent: x\n${V1}${end}`);
    const expected = `: ping${end}${V03}${end}id: 7\nevent: x\n${V03}${end}`;
    for (const size of [1, 2, 3, 7, all.length]) {
      const chunks = Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
      expect(await read(a2aStream("V1_0", stream(chunks)))).toBe(expected);
    }
  });

  it("joins data spread over several lines", async () => {
    const text = JSON.stringify(envelope({ message: { role: "ROLE_AGENT", parts: [] } }), null, 1);
    const spread = text.split("\n").map((line) => `data: ${line}`).join("\n");
    expect(await read(a2aStream("V1_0", stream([bytes(`${spread}\n\n`)])))).toBe(
      `${event({ kind: "message", role: "agent", parts: [] })}\n\n`
    );
  });

  it("passes on what is no answer, and an error, as it came", async () => {
    const text = `event: error\ndata: {"jsonrpc":"2.0","id":1,"error":{"code":-32603}}\n\ndata: [DONE]\n\nretry: 5\n\n`;
    expect(await read(a2aStream("V1_0", stream([bytes(text)])))).toBe(text);
  });

  it("does not hold back an event until the next one", async () => {
    const reader = a2aStream(
      "V1_0",
      new ReadableStream({ start: (controller) => controller.enqueue(bytes(`${V1}\n\n`)) }) // and stays open
    ).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(`${V03}\n\n`);
  });

  it("relays a last event the agent did not finish", async () => {
    expect(await read(a2aStream("V1_0", stream([bytes(V1)])))).toBe(V03);
  });

  it("gives up on an event that never ends", async () => {
    const chunk = bytes("x".repeat(6 * 1024 * 1024));
    await expect(read(a2aStream("V1_0", stream([chunk, chunk, chunk, chunk])))).rejects.toThrow("too large");
  });

  it("hangs up on the agent when the caller leaves", async () => {
    const cancelled = vi.fn();
    const endless = new ReadableStream({ pull: (controller) => controller.enqueue(bytes(`${V1}\n\n`)), cancel: cancelled });
    const reader = a2aStream("V1_0", endless).getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalled());
  });
});
