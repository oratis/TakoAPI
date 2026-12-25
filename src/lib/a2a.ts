import type { A2AVersion } from "@prisma/client";
import { newRpcId } from "@/lib/apikey";

// The two A2A versions an agent may speak. Our callers and our own code, billing included,
// know 0.3 only. An agent that speaks 1.0 alone refuses a 0.3 request, so for such an agent
// the request is translated on its way out and the answer on its way back.
// What changed: https://a2a-protocol.org/v1.0.0/specification/ §9 and appendix A. Field names
// are those of the normative a2a.proto; where 1.0 says something 0.3 cannot, this does what
// the official SDK's 0.3 compatibility layer does.

type Json = Record<string, unknown>;
type Translate = (value: Json) => Json;

function obj(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

/** `translate` for a value that may turn out not to be an object, which is then left alone. */
const one = (translate: Translate) => (value: unknown) => {
  const object = obj(value);
  return object ? translate(object) : value;
};
const each = (translate: Translate) => (value: unknown) =>
  Array.isArray(value) ? value.map(one(translate)) : value;

/** The object with some of its fields translated: those it has. Nothing is made up. */
function withFields(object: Json, fields: Record<string, (value: unknown) => unknown>): Json {
  const out = { ...object };
  for (const [name, translate] of Object.entries(fields)) if (name in out) out[name] = translate(out[name]);
  return out;
}

// ── 0.3 → 1.0: what we send ──────────────────────────────────────────────

function partToV1(part: Json): Json {
  const { kind, file, ...rest } = part;
  if (kind !== "file") return rest; // `text` and `data` keep their names; `kind` is gone
  const { bytes, uri, name, mimeType } = obj(file) ?? {};
  return {
    ...rest,
    ...(bytes !== undefined ? { raw: bytes } : { url: uri }),
    ...(name ? { filename: name } : {}),
    ...(mimeType ? { mediaType: mimeType } : {}),
  };
}

function messageToV1(message: Json): Json {
  const out = withFields(message, {
    role: (role) => (role === "agent" ? "ROLE_AGENT" : "ROLE_USER"),
    parts: each(partToV1),
  });
  delete out.kind;
  return out;
}

// ── 1.0 → 0.3: what we get back ──────────────────────────────────────────

function partToV03(part: Json): Json {
  const { text, raw, url, data, filename, mediaType, ...rest } = part;
  if (text !== undefined) return { kind: "text", text, ...rest };
  if (raw !== undefined || url !== undefined) {
    const file = {
      ...(raw !== undefined ? { bytes: raw } : { uri: url }),
      ...(filename ? { name: filename } : {}),
      ...(mediaType ? { mimeType: mediaType } : {}),
    };
    return { kind: "file", file, ...rest };
  }
  if (data === undefined) return part;
  if (obj(data)) return { kind: "data", data, ...rest };
  // 0.3 has objects only here; 1.0 allows any JSON value.
  return { kind: "data", data: { value: data }, ...rest, metadata: { ...obj(rest.metadata), data_part_compat: true } };
}

const messageToV03: Translate = (message) => ({
  kind: "message",
  ...withFields(message, {
    role: (role) => (role === "ROLE_USER" || role === "user" ? "user" : "agent"),
    parts: each(partToV03),
  }),
});

/** TASK_STATE_INPUT_REQUIRED → input-required */
function stateToV03(state: unknown): unknown {
  if (typeof state !== "string") return state;
  const name = state.replace(/^TASK_STATE_/, "").toLowerCase().replace(/_/g, "-");
  return name === "unspecified" ? "unknown" : name;
}

const statusToV03 = one((status) => withFields(status, { state: stateToV03, message: one(messageToV03) }));
const artifactToV03: Translate = (artifact) => withFields(artifact, { parts: each(partToV03) });

const taskToV03: Translate = (task) => ({
  kind: "task",
  ...withFields(task, { status: statusToV03, artifacts: each(artifactToV03), history: each(messageToV03) }),
});

const FINAL_STATES = new Set<unknown>(["completed", "canceled", "failed", "rejected"]);

const statusUpdateToV03: Translate = (update) => {
  const event = withFields(update, { status: statusToV03 });
  // 1.0 dropped `final`: there the end of the stream says it. 0.3 requires it.
  return { kind: "status-update", ...event, final: FINAL_STATES.has(obj(event.status)?.state) };
};

const artifactUpdateToV03: Translate = (update) => ({
  kind: "artifact-update",
  ...withFields(update, { artifact: one(artifactToV03) }),
});

// A 1.0 result is a wrapper with one member, whose name says what is inside.
const RESULTS: Record<string, Translate> = {
  task: taskToV03,
  message: messageToV03,
  statusUpdate: statusUpdateToV03,
  artifactUpdate: artifactUpdateToV03,
};

/**
 * A JSON-RPC answer, or the payload of one stream event, in its 0.3 form. Errors look the
 * same in both versions. What is not a 1.0 result, such as that of an agent which declares
 * 1.0 and answers in 0.3, is returned as it came.
 */
export function a2aAnswer(version: A2AVersion, answer: unknown): unknown {
  if (version !== "V1_0") return answer;
  const envelope = obj(answer);
  const result = obj(envelope?.result);
  if (!result || "kind" in result) return answer;
  for (const [member, translate] of Object.entries(RESULTS)) {
    const inner = obj(result[member]);
    if (inner) return { ...envelope, result: translate(inner) };
  }
  return answer;
}

/** The HTTP request that puts a 0.3 message to an agent. */
export function a2aRequest(version: A2AVersion, call: "send" | "stream", message: Json) {
  const v1 = version === "V1_0";
  const method = v1
    ? { send: "SendMessage", stream: "SendStreamingMessage" }[call]
    : { send: "message/send", stream: "message/stream" }[call];
  return {
    headers: {
      "Content-Type": "application/json",
      Accept: call === "stream" ? "text/event-stream" : "application/json",
      // Without it a 1.0 server must assume 0.3, and refuse.
      ...(v1 ? { "A2A-Version": "1.0" } : {}),
    } as Record<string, string>,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: newRpcId(),
      method,
      params: { message: v1 ? messageToV1(message) : message },
    }),
  };
}

// An event has to be complete before it can be translated. This bounds what one that never
// ends can take up, and leaves room for a file in it.
const MAX_EVENT_CHARS = 16 * 1024 * 1024;

/** One server-sent event with its data translated; as it came if there is nothing to translate. */
function eventToV03(event: string): string {
  const lines = event.split(/\r\n|\n|\r/);
  const isData = (line: string) => line.startsWith("data:");
  let answer: unknown;
  try {
    answer = JSON.parse(lines.filter(isData).map((line) => line.slice(5)).join("\n"));
  } catch {
    return event; // a heartbeat
  }
  const translated = a2aAnswer("V1_0", answer);
  if (translated === answer) return event;
  return [...lines.filter((line) => !isData(line)), `data: ${JSON.stringify(translated)}`].join("\n");
}

/** The body of an agent's event stream as 0.3 events. From a 0.3 agent, the very same bytes. */
export function a2aStream(
  version: A2AVersion,
  body: ReadableStream<Uint8Array<ArrayBuffer>>
): ReadableStream<Uint8Array<ArrayBuffer>> {
  if (version !== "V1_0") return body;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const boundary = /\r\n\r\n|\n\n|\r\r/g;
  let buffer = "";
  return body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        // What was searched before is not searched again, but a boundary may straddle chunks.
        boundary.lastIndex = Math.max(0, buffer.length - 3);
        buffer += decoder.decode(chunk, { stream: true });
        let start = 0;
        for (let end = boundary.exec(buffer); end; end = boundary.exec(buffer)) {
          controller.enqueue(encoder.encode(eventToV03(buffer.slice(start, end.index)) + end[0]));
          start = boundary.lastIndex;
        }
        buffer = buffer.slice(start);
        if (buffer.length > MAX_EVENT_CHARS) throw new Error("Event too large to translate");
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer) controller.enqueue(encoder.encode(eventToV03(buffer)));
      },
    })
  );
}
