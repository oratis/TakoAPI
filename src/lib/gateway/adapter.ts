import { z } from "zod";
import type { Counters } from "./settlement";

export const chatRequest = z
  .strictObject({
    model: z.string(),
    messages: z
      .array(
        z.strictObject({
          role: z.enum(["user", "system", "assistant", "developer"]),
          content: z
            .string()
            .min(1)
            .max(256_000)
            .refine((text) => text.trim().length > 0),
        })
      )
      .min(1)
      .max(256),
    max_tokens: z.int().positive().optional(),
    max_completion_tokens: z.int().positive().optional(),
    stream: z.boolean().default(false),
    stream_options: z.strictObject({ include_usage: z.boolean() }).optional(),
  })
  .refine((r) => !r.stream_options || r.stream, { path: ["stream_options"] })
  .refine((r) => !(r.max_tokens && r.max_completion_tokens), { path: ["max_completion_tokens"] });

const tokens = z.int().min(0).max(100_000_000);
const counters = z.object({ prompt_tokens: tokens, completion_tokens: tokens, total_tokens: tokens });
const finish = z.enum(["stop", "length"]);
const answer = z.object({
  id: z.unknown().optional(),
  choices: z
    .array(
      z.object({
        index: z.literal(0),
        message: z.object({ role: z.literal("assistant"), content: z.string().min(1) }),
        finish_reason: finish,
      })
    )
    .length(1),
  error: z.never().optional(),
  usage: z.unknown().optional(),
});
const event = z.object({
  id: z.unknown().optional(),
  error: z.never().optional(),
  choices: z
    .array(
      z.object({
        index: z.literal(0),
        delta: z.object({ role: z.literal("assistant").optional(), content: z.string().nullish() }),
        finish_reason: finish.nullish(),
      })
    )
    .max(1),
  usage: z.unknown().optional(),
});

// Limit decoded response sizes even for compressed, chunked or malformed
// upstream responses. Never forward vendor headers, errors or raw events.
async function* textChunks(body: ReadableStream<Uint8Array>, maxBytes = 8 * 1024 * 1024) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new RangeError("Size limit exceeded");
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readJson(body: ReadableStream<Uint8Array>, maxBytes?: number) {
  let text = "";
  for await (const part of textChunks(body, maxBytes)) text += part;
  return JSON.parse(text) as unknown;
}

type Receipt = (ref: string | undefined, cost: number | undefined) => void;
function receipt(id: unknown, usage: unknown, callback?: Receipt) {
  if (!callback) return;
  const ref = typeof id === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(id) ? id : undefined;
  const cost = z.object({ cost: z.number().nonnegative().max(10_000_000) }).safeParse(usage).data?.cost;
  if (ref || cost !== undefined) callback(ref, cost);
}

export async function readAnswer(body: ReadableStream<Uint8Array>, onReceipt?: Receipt) {
  const result = answer.parse(await readJson(body));
  receipt(result.id, result.usage, onReceipt);
  return { choices: result.choices, usage: counters.safeParse(result.usage).data };
}

// Parse SSE records across UTF-8 / CRLF / JSON boundaries. A complete
// stream needs text, an explicit finish and a terminal [DONE]. Usage is
// checked separately so absent metering never becomes a fabricated zero.
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  onDelta: (choices: z.infer<typeof event>["choices"]) => void,
  onUsage: (usage: Counters | undefined) => void,
  onReceipt?: Receipt
) {
  let buffer = "";
  let sawText = false;
  let stopped: z.infer<typeof finish> | undefined;
  let metered = false;
  for await (const text of textChunks(body)) {
    buffer += text;
    let boundary: RegExpExecArray | null;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const frame = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const raw = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
        .trim();
      if (!raw) continue;
      if (raw === "[DONE]") {
        if (!sawText || !stopped) throw new Error("Incomplete stream");
        return;
      }
      const { choices, usage, id } = event.parse(JSON.parse(raw));
      receipt(id, usage, onReceipt);
      const choice = choices[0];
      // OpenRouter may repeat the assistant role and finish reason on an
      // empty index-0 usage trailer. The schema already restricts the role
      // to "assistant". Count the usage without emitting a second finish.
      if (choice && stopped) {
        if (
          !onReceipt ||
          usage == null ||
          choice.delta.content ||
          (choice.finish_reason && choice.finish_reason !== stopped)
        )
          throw new Error("Unexpected choice");
      } else if (choice) {
        sawText ||= !!choice.delta.content;
        stopped = choice.finish_reason ?? undefined;
        onDelta(choices);
      }
      if (usage != null) {
        if (!stopped || metered) throw new Error("Unexpected usage");
        metered = true;
        onUsage(counters.safeParse(usage).data);
      }
    }
    if (buffer.length > 1_048_576) throw new Error("Event too large");
  }
  throw new Error("Stream interrupted");
}
