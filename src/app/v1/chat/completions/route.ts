import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { A2AVersion, PricingModel } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { runModel } from "@/lib/gateway/chat";
import { readJson } from "@/lib/gateway/adapter";
import { a2aAnswer, a2aRequest, a2aStream } from "@/lib/a2a";
import { authenticateApiKey, gatewayRateLimit, newRpcId } from "@/lib/apikey";
import { agentMeter,quoteChanged } from "@/lib/gateway/agent";
import { checkRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { logGatewayRejection } from "@/lib/gatewayLog";
import {
  computeBilledUsd,
  debitInvocation,
  describeBalance,
  isBillableOutcome,
  meterInvocation,
  reserveCredit,
  settleInvocation,
  startInvocation,
} from "@/lib/billing";
import { x402Offer } from "@/lib/x402/config";
import {
  finishPayment,
  paymentRequired,
  paymentRequiredHeaders,
  streamingNotPayable,
  takePayment,
  x402IpLimit,
  x402Request,
  type ClaimedPayment,
  type Refusal,
} from "@/lib/x402/gateway";
import { asCharged, asksForPayment, paymentRelay, type PaymentRelay } from "@/lib/x402/upstream";

// OpenAI-compatible shim: point any OpenAI SDK at this base URL and set
// `model` to an agent slug. Low-friction on-ramp to the gateway.
// See docs/agent-marketplace/01-landscape-and-standards.md (lingua franca).
const TIMEOUT_MS = 30_000;
// A stream is bounded by the length of the agent's answer rather than by one
// round-trip, so it gets the same longer budget as /v1/agents/[slug]/stream.
const STREAM_TIMEOUT_MS = 120_000;
const ROUTE = "/v1/chat/completions";

// Agent token counts are not measured here — A2A carries none, and the
// upstream agent is free to be something other than an LLM. Reporting zeros keeps the
// field SDKs and cost dashboards expect present without inventing numbers for it.
const ZERO_USAGE = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } as const;

// OpenAI accepts `content` as a plain string or as an array of typed parts. We read the
// text of each; there is no transport here for image/audio parts, so they contribute
// nothing rather than failing the request.
const contentPartSchema = z.object({ text: z.string().optional() });

const chatCompletionSchema = z.object({
  model: z.string().min(1),
  messages: z
    .array(
      z.object({
        role: z.string().min(1),
        content: z.union([z.string(), z.array(contentPartSchema)]).nullish(),
      })
    )
    .min(1),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).nullish(),
});

type ChatMessage = z.infer<typeof chatCompletionSchema>["messages"][number];

/** OpenAI's error envelope. `param`/`code` are always present in its real responses. */
function openaiError(
  message: string,
  type: string,
  status: number,
  extra: { param?: string | null; code?: string | null; headers?: Record<string, string> } = {}
) {
  return NextResponse.json(
    { error: { message, type, param: extra.param ?? null, code: extra.code ?? null } },
    { status, headers: extra.headers }
  );
}

/** An x402 refusal in OpenAI's envelope. */
function paymentError({ status, error, detail, headers }: Refusal) {
  const type = status === 429 ? "rate_limit_error" : status === 503 ? "server_error" : "payment_error";
  return openaiError(detail, type, status, { code: error.toLowerCase().replace(/ /g, "_"), headers });
}

/**
 * The agent wants to be paid by the caller. Its terms fit this API only as a header; an agent
 * that puts them in the task, as a2a-x402 does, can be paid through the A2A route alone.
 */
function upstreamPaymentError(slug: string, headers: Record<string, string>) {
  const how = headers["payment-required"]
    ? "Its terms are in the PAYMENT-REQUIRED header."
    : `Use POST /v1/agents/${slug}/message to see its terms and pay.`;
  return openaiError(`'${slug}' charges its callers itself. ${how}`, "payment_error", 402, {
    code: "payment_required",
    headers,
  });
}

function invalidRequest(message: string, param: string | null = null) {
  return openaiError(message, "invalid_request_error", 400, { param });
}

function obj(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** Concatenated text of an A2A `parts[]`; non-text parts (file, data) contribute nothing. */
function partsText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  let out = "";
  for (const part of parts) {
    const text = obj(part)?.text;
    if (typeof text === "string") out += text;
  }
  return out;
}

/** Text of one OpenAI message, whichever of the two `content` shapes it used. */
function messageText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => part.text ?? "").join("");
}

/**
 * The whole conversation as A2A parts, one part per turn, in order.
 *
 * A2A sends a single Message per request and its `role` is limited to user|agent, so the
 * per-turn OpenAI role rides on the part's `metadata` (which the spec leaves open) rather
 * than being dropped. Agents that ignore part metadata still receive every turn in order
 * — previously only the last user line was forwarded, which silently discarded the system
 * prompt and all history, so multi-turn callers got an agent with amnesia.
 */
function toA2AParts(messages: ChatMessage[]) {
  return messages
    .map((m) => ({ kind: "text" as const, text: messageText(m.content), metadata: { role: m.role } }))
    .filter((part) => part.text.length > 0);
}

/** Answer text of a non-streamed A2A `message/send` result, whichever shape it came back in. */
function extractText(result: Record<string, unknown> | undefined): string {
  if (!result) return "";
  const artifacts = result.artifacts;
  if (Array.isArray(artifacts) && artifacts.length > 0) {
    return artifacts.map((artifact) => partsText(obj(artifact)?.parts)).join("");
  }
  return (
    partsText(result.parts) ||
    partsText(obj(result.message)?.parts) ||
    partsText(obj(obj(result.status)?.message)?.parts)
  );
}

type StreamEvent = { delta: string; state: string | null; rpcError: boolean };

/**
 * Text an A2A stream event contributes to the completion.
 *
 * Task snapshots (`kind: "task"`) repeat what the incremental events already carried, so
 * only their status message is taken — emitting their artifacts too would send the answer
 * twice. A `message` event echoing our own turn back is likewise not part of the answer.
 */
function eventDelta(result: Record<string, unknown>): string {
  switch (result.kind) {
    case "artifact-update":
      return partsText(obj(result.artifact)?.parts);
    case "status-update":
    case "task":
      return partsText(obj(obj(result.status)?.message)?.parts);
    case "message":
      return result.role === "user" ? "" : partsText(result.parts);
    default:
      return partsText(result.parts) || partsText(obj(result.message)?.parts);
  }
}

/**
 * One SSE event block (everything between two blank lines) → what it means for us.
 * Returns null for anything we cannot use: comments, keep-alives, unparseable payloads.
 */
function parseEvent(raw: string): StreamEvent | null {
  const data = raw
    .split(/\r\n|\n|\r/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, "")) // SSE strips one space after the colon
    .join("\n");
  if (!data || data === "[DONE]") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const envelope = obj(parsed);
  if (!envelope) return null;
  const result = obj(envelope.result);
  if (!result) {
    // A JSON-RPC error frame: the agent failed mid-stream even though the HTTP response
    // was 200. Surfacing it matters for billing — see the settle() call on `rpcError`.
    return envelope.error ? { delta: "", state: null, rpcError: true } : null;
  }
  const state = obj(result.status)?.state;
  return {
    delta: eventDelta(result),
    state: typeof state === "string" ? state : null,
    rpcError: false,
  };
}

// SSE separates events with a blank line, which may use any of the three line endings.
const EVENT_BOUNDARY = /\r\n\r\n|\n\n|\r\r/;

type GatewayContext = {
  quote: ReturnType<typeof agentMeter>;
  slug: string;
  message: Record<string, unknown>;
  agent: {
    id: string;
    endpointUrl: string;
    a2aVersion: A2AVersion;
    pricingModel: PricingModel;
    unitPriceUsd: unknown;
  };
  apiKeyId: string | null;
  userId: string | null;
  /** Credit reserved for this call; every path must hand it to a metering function. */
  holdId: string | null;
  /** The x402 payment for this call, instead of credit. Never set for a stream. */
  payment: ClaimedPayment | null;
  /** What to carry between the caller and an agent that charges for itself. */
  relay: PaymentRelay;
  /** Aborts when the caller disconnects. */
  signal: AbortSignal;
};

/**
 * `stream: true` → relay the agent's A2A `message/stream` SSE as OpenAI
 * `chat.completion.chunk` frames, terminated by `data: [DONE]`.
 *
 * Billing follows the same discipline as /v1/agents/[slug]/stream: the Invocation row is
 * opened unpriced before any byte is relayed (so a stream that dies still lands in the
 * denominator) and priced only when the relay reaches the end of the upstream stream over
 * a non-error response. An aborted, disconnected or JSON-RPC-failed stream costs nothing.
 */
async function streamCompletion(ctx: GatewayContext, includeUsage: boolean): Promise<Response> {
  const request = a2aRequest(ctx.agent.a2aVersion, "stream", ctx.message);

  const started = Date.now();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), STREAM_TIMEOUT_MS);
  const meterBase = {
    ...ctx.quote,
    streaming: true,
    apiKeyId: ctx.apiKeyId,
    userId: ctx.userId,
    agentId: ctx.agent.id,
    protocol: "OPENAI_COMPAT" as const,
    holdId: ctx.holdId,
  };
  const trace = { "X-Request-Id": meterBase.requestId };

  let upstream: Response;
  try {
    upstream = await fetch(ctx.agent.endpointUrl, {
      method: "POST",
      headers: { ...ctx.relay.request, ...request.headers },
      body: request.body,
      signal: abort.signal,
    });
  } catch {
    clearTimeout(timer);
    await meterInvocation({
      ...meterBase,
      status: 502,
      latencyMs: Date.now() - started,
      errorCode: "UPSTREAM_UNREACHABLE",
      billedUsd: 0,
    });
    return openaiError("Agent unreachable", "upstream_error", 502, { headers: trace });
  }

  const relayed = ctx.relay.response(upstream);
  if (ctx.relay.open && upstream.status === 402) {
    clearTimeout(timer);
    upstream.body?.cancel().catch(() => {});
    await meterInvocation({
      ...meterBase,
      status: 402,
      latencyMs: Date.now() - started,
      errorCode: "UPSTREAM_PAYMENT_REQUIRED",
      billedUsd: 0,
    });
    return upstreamPaymentError(ctx.slug, { ...relayed, ...trace });
  }

  // An OpenAI client cannot read an error out of a stream it never gets, so a failed or
  // bodiless upstream is answered as a normal error response and billed nothing.
  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer);
    upstream.body?.cancel().catch(() => {});
    await meterInvocation({
      ...meterBase,
      status: upstream.ok ? 502 : upstream.status,
      latencyMs: Date.now() - started,
      errorCode: upstream.ok ? "NO_STREAM_BODY" : "UPSTREAM_ERROR",
      billedUsd: 0,
    });
    return openaiError(
      upstream.ok ? "Agent did not return a stream" : "Agent returned an error",
      "upstream_error",
      502,
      { headers: trace }
    );
  }

  // An agent that does not implement `message/stream` answers HTTP 200 with a plain
  // JSON-RPC body. That is ok + non-null body, so the guard above passes; it carries
  // no `data:` lines and no blank-line boundary, so `parseEvent` never runs and the
  // relay reached `done` with rpcError === false — handing the caller a well-formed
  // but empty completion and charging the full unit price for it. Require the
  // declared content type instead.
  const upstreamType = upstream.headers.get("content-type") ?? "";
  if (!upstreamType.toLowerCase().includes("text/event-stream")) {
    clearTimeout(timer);
    upstream.body.cancel().catch(() => {});
    await meterInvocation({
      ...meterBase,
      status: 502,
      latencyMs: Date.now() - started,
      errorCode: "UPSTREAM_BAD_RESPONSE",
      billedUsd: 0,
    });
    return openaiError("Agent did not return a stream", "upstream_error", 502, { headers: trace });
  }

  const invocationId = await startInvocation({
    ...meterBase,
    status: upstream.status,
    latencyMs: Date.now() - started,
    billedUsd: 0,
  });

  let settled = false;
  let taskState: string | null = null;
  const settle = async (status: number, errorCode: string | null) => {
    if (settled) return;
    settled = true;
    // Only a stream that ran to completion, over a non-error response, with a task that
    // did not fail or stop to ask for something, is billable.
    const billedUsd = isBillableOutcome({ status, errorCode, taskState })
      ? computeBilledUsd(ctx.agent.pricingModel, ctx.agent.unitPriceUsd)
      : 0;
    await settleInvocation(invocationId, {
      ...meterBase,
      status,
      latencyMs: Date.now() - started,
      taskState,
      errorCode,
      billedUsd,
    });
  };

  // `id` and `created` are fixed for the life of the completion, as OpenAI's are.
  const completionId = `chatcmpl_${newRpcId()}`;
  const created = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const frame = (payload: unknown) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
  const chunk = (delta: Record<string, string>, finishReason: string | null) => ({
    id: completionId,
    object: "chat.completion.chunk",
    created,
    model: ctx.slug,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });

  const reader = a2aStream(ctx.agent.a2aVersion, upstream.body).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let rpcError = false;
  // An upstream that declares text/event-stream and then closes without ever
  // emitting a parseable event delivered nothing. Billing keys off this so an
  // empty 200 body cannot be scored as a successful call.
  let sawEvent = false;

  const abandon = async () => {
    reader.cancel().catch(() => {});
    clearTimeout(timer);
    await settle(499, "CLIENT_DISCONNECTED");
  };

  const out = new ReadableStream<Uint8Array>({
    start(controller) {
      // OpenAI's first chunk announces the role; content deltas follow.
      controller.enqueue(frame(chunk({ role: "assistant" }, null)));
    },
    async pull(controller) {
      try {
        // Keep reading until there is something to hand over. A stream whose `pull`
        // resolves without enqueuing is not pulled again, so returning after a chunk
        // that held no text (a lone `working` status update, which is how most agents
        // open) hung the response for good and left the call unsettled.
        let relayed = false;
        while (!relayed) {
          const { done, value } = await reader.read();
          if (done) {
            clearTimeout(timer);
            if (rpcError) {
              // The OpenAI SDKs raise on a `data:` frame carrying an `error` key, which is
              // the only way to report a mid-stream failure once headers are flushed.
              controller.enqueue(
                frame({ error: { message: "Agent returned an error", type: "upstream_error" } })
              );
            } else {
              controller.enqueue(frame(chunk({}, "stop")));
              if (includeUsage) {
                // OpenAI sends usage in a trailing choice-less chunk, and only on request.
                controller.enqueue(
                  frame({
                    id: completionId,
                    object: "chat.completion.chunk",
                    created,
                    model: ctx.slug,
                    choices: [],
                    usage: ZERO_USAGE,
                  })
                );
              }
            }
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            // Settle BEFORE closing. `controller.close()` ends the HTTP response, and
            // Cloud Run may stop giving this instance CPU the moment it does, so a
            // debit awaited afterwards is the same fire-and-forget hazard this branch
            // removed everywhere else — it would lose the charge silently, leaving the
            // Invocation row stuck unpriced. This is the only path that charges, and
            // only when the agent did not report a failure through the stream.
            await settle(
              rpcError || !sawEvent ? 502 : upstream.status,
              rpcError ? "UPSTREAM_ERROR" : sawEvent ? null : "NO_STREAM_CONTENT"
            );
            controller.close();
            return;
          }

          buffer += decoder.decode(value, { stream: true });
          let boundary = EVENT_BOUNDARY.exec(buffer);
          while (boundary) {
            const event = parseEvent(buffer.slice(0, boundary.index));
            buffer = buffer.slice(boundary.index + boundary[0].length);
            if (event) {
              sawEvent = true;
              if (event.state) taskState = event.state;
              if (event.rpcError) rpcError = true;
              if (event.delta) {
                controller.enqueue(frame(chunk({ content: event.delta }, null)));
                relayed = true;
              }
            }
            boundary = EVENT_BOUNDARY.exec(buffer);
          }
        }
      } catch (err) {
        // Upstream broke mid-stream, or STREAM_TIMEOUT_MS aborted it. The caller did not
        // get a complete answer, so bill nothing — but do record what happened.
        clearTimeout(timer);
        await settle(502, "STREAM_ABORTED");
        controller.error(err);
      }
    },
    cancel: abandon,
  });

  // Next only cancels a body it has started to send. A caller who left before the headers
  // went out would otherwise leave this call unsettled and its credit reserved.
  if (ctx.signal.aborted) void abandon();
  else ctx.signal.addEventListener("abort", () => void abandon(), { once: true });

  return new Response(out, {
    status: 200,
    headers: {
      ...relayed,
      "X-Request-Id": invocationId ?? meterBase.requestId,
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

/** Default path: one A2A `message/send`, answered as a whole `chat.completion`. */
async function sendCompletion(ctx: GatewayContext): Promise<Response> {
  const request = a2aRequest(ctx.agent.a2aVersion, "send", ctx.message);

  const started = Date.now();
  let status = 502;
  let errorCode: string | null = null;
  let taskState: string | null = null;
  let replyText = "";
  let relayed: Record<string, string> = {};
  let paymentDue = false;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(ctx.agent.endpointUrl, {
      method: "POST",
      headers: { ...ctx.relay.request, ...request.headers },
      body: request.body,
      signal: abort.signal,
    });
    status = res.status;
    relayed = ctx.relay.response(res);
    const envelope = obj(a2aAnswer(ctx.agent.a2aVersion, await res.json().catch(() => null)));
    const result = obj(envelope?.result);
    paymentDue = ctx.relay.open && (status === 402 || asksForPayment(result));
    if (paymentDue) {
      errorCode = "UPSTREAM_PAYMENT_REQUIRED";
    } else if (!envelope) {
      // No parseable JSON-RPC envelope at all: the agent sent HTML, an empty body,
      // or the 30-second abort landed while the body was being read. `res.json()`
      // rejects and the catch below swallows it, so without this branch `status`
      // stayed 200, `errorCode` stayed null, and the caller was charged full price
      // for an empty completion — the timeout case being the worst, since a client
      // that retries drains its balance.
      status = 502;
      errorCode = abort.signal.aborted ? "UPSTREAM_TIMEOUT" : "UPSTREAM_BAD_RESPONSE";
    } else if (!result) {
      // A JSON-RPC response carrying no `result` is a failure however it is dressed:
      // an `error` envelope, a bare `{"result":null}`, or a proxy's own
      // `{"status":"ok"}`. Keying this branch on `envelope.error` caught only the
      // first shape and let every other one through as a success — HTTP 200,
      // finish_reason "stop", empty content, and charged full price. Same class of
      // loss as the `!envelope` branch above.
      status = 502;
      errorCode = envelope.error ? "UPSTREAM_ERROR" : "UPSTREAM_BAD_RESPONSE";
    } else {
      const state = obj(result?.status)?.state;
      if (typeof state === "string") taskState = state;
      replyText = extractText(result);
      // A completion is its text; a task that was only accepted has none, and nothing here to
      // follow it up with. An on-chain payment cannot be given back, so do not take one.
      if (ctx.payment && !replyText && isBillableOutcome({ status, errorCode, taskState })) {
        errorCode = "UPSTREAM_EMPTY_REPLY";
      }
    }
  } catch {
    errorCode = "UPSTREAM_UNREACHABLE";
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = Date.now() - started;

  // Billed calls are awaited before responding — see debitInvocation() for why a
  // fire-and-forget debit is not guaranteed to run on Cloud Run.
  const billable = isBillableOutcome({ status, errorCode, taskState });
  const call = {
    apiKeyId: ctx.apiKeyId,
    userId: ctx.userId,
    agentId: ctx.agent.id,
    protocol: "OPENAI_COMPAT" as const,
    status,
    latencyMs,
    taskState,
    errorCode,
  };
  let headers = relayed;
  if (ctx.payment) {
    const paid = await finishPayment(ctx.payment, call, billable);
    if (!paid.ok) return paymentError(paid.refusal);
    headers = paid.headers;
  } else {
    const billedUsd = billable ? computeBilledUsd(ctx.agent.pricingModel, ctx.agent.unitPriceUsd) : 0;
    const meter = { ...call, billedUsd, holdId: ctx.holdId, ...ctx.quote };
    headers = {...headers,"X-Request-Id":meter.requestId};
    if (billedUsd > 0) {
      await debitInvocation(meter);
    } else {
      await meterInvocation(meter);
    }
  }

  if (paymentDue) return upstreamPaymentError(ctx.slug, relayed);

  // `|| status >= 400`: an upstream 4xx/5xx whose body happened to parse as a result
  // envelope used to be relayed to the caller as HTTP 200 with an empty completion,
  // swallowing the real status. The sibling A2A route forwards the upstream status
  // (agents/[slug]/message/route.ts), and this one now fails closed too.
  if (errorCode || status >= 400) {
    return openaiError(
      errorCode === "UPSTREAM_UNREACHABLE" || errorCode === "UPSTREAM_TIMEOUT"
        ? "Agent unreachable"
        : "Agent returned an error",
      "upstream_error",
      502,
      { headers }
    );
  }

  return NextResponse.json(
    {
      id: `chatcmpl_${newRpcId()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: ctx.slug,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: replyText },
          logprobs: null,
          finish_reason: "stop",
        },
      ],
      usage: ZERO_USAGE,
    },
    { headers }
  );
}

export async function POST(req: NextRequest) {
  const suppliedKey = req.headers.get("authorization") || req.headers.get("x-api-key");
  const keyRecord = await authenticateApiKey(suppliedKey);
  const unauthenticated = () => {
    logGatewayRejection({ route: ROUTE, reason: "unauthenticated", status: 401 });
    return openaiError("Invalid or missing API key", "authentication_error", 401);
  };
  const x402 = x402Request(req.headers);
  // A key that does not work is told so, rather than being asked for money instead.
  if (!keyRecord && (!x402 || (suppliedKey && !x402.signature))) return unauthenticated();

  const rl = keyRecord
    ? await checkRateLimit(req, {
        key: `gw:${keyRecord.id}`,
        windowMs: 60_000,
        max: gatewayRateLimit(keyRecord),
        perIp: false,
      })
    : await x402IpLimit(req);
  if (!rl.ok) {
    logGatewayRejection({
      route: ROUTE,
      reason: "rate_limited",
      status: 429,
      apiKeyId: keyRecord?.id,
      userId: keyRecord?.userId,
    });
    return rateLimitResponse(rl.retryAfterMs);
  }

  let raw: unknown;
  try {
    raw = req.body ? await readJson(req.body, 4 * 1024 * 1024) : null;
  } catch (err) {
    if (err instanceof RangeError) return openaiError("Request too large", "invalid_request_error", 413);
    raw = null;
  }
  const requested = obj(raw)?.model;
  // Resolve historical exact slugs first, including unpublished records.
  // Native requests use a strict schema before the A2A parser strips fields.
  if (typeof requested === "string" && requested.startsWith("model:") &&
    !await prisma.agent.findUnique({ where:{slug:requested}, select:{id:true} })) {
    if (!keyRecord) return unauthenticated();
    return runModel(req,raw,keyRecord);
  }
  const parsed = chatCompletionSchema.safeParse(raw);
  // The agent is named in the body, so a keyless request without a readable one is not
  // asking for anything that has a price.
  if (!parsed.success && !keyRecord && !x402?.signature) return unauthenticated();
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const param = issue.path.join(".");
    return invalidRequest(
      param ? `Invalid value for '${param}': ${issue.message}` : issue.message,
      param || null
    );
  }
  const { model: slug, messages, stream } = parsed.data;

  const parts = toA2AParts(messages);
  // Reject here rather than at the upstream: a request whose every turn is empty has
  // nothing to ask the agent, and asking anyway would bill the caller for it.
  if (parts.length === 0) {
    return invalidRequest("No message content to send to the agent", "messages");
  }

  const row = await prisma.agent.findFirst({
    where: { slug, status: "APPROVED" },
    select: {
      id: true,
      slug: true,
      endpointUrl: true,
      a2aVersion: true,
      pricingModel: true,
      unitPriceUsd: true,
      paymentMode: true,
      healthStatus:true,
    },
  });
  const agent = row && asCharged(row);
  if (row && quoteChanged(row,req.headers)) {
    return openaiError("Refresh the current price before calling this agent.", "payment_error", 409,{code:"quote_changed"});
  }
  const offer = agent && x402 && x402Offer(x402.config, agent, "chat");
  // One payment buys one answer that is either good or not charged. A stream is neither
  // until it is over, by which time the caller has it.
  if (offer && stream && (!keyRecord || x402?.signature)) return paymentError(streamingNotPayable(slug));
  const paying = offer && x402?.signature ? { offer, signature: x402.signature } : null;
  // Past this line there is a key or a payment. `reserveCredit` does not refuse a call that
  // belongs to nobody, so nothing further down would. Free agents still need a key, which is
  // what limits their use.
  if (!keyRecord && !paying) return offer ? paymentError(paymentRequired(offer)) : unauthenticated();
  if (!agent) {
    return openaiError(`Unknown agent '${slug}'`, "invalid_request_error", 404, { param: "model" });
  }
  if (!agent.endpointUrl) {
    return openaiError(
      `'${slug}' is an open-source project, not an invokable agent`,
      "invalid_request_error",
      400,
      { param: "model" }
    );
  }

  // Either claim the caller's payment or reserve the price from their credit, never both.
  // Last step before the (billable) upstream call: a return between here and the handlers
  // below would use the payment up, or strand the reservation, for nothing.
  const userId = keyRecord?.userId ?? null;
  const taken =
    paying &&
    (await takePayment(req, paying.offer, paying.signature, { userId, upstreamTimeoutMs: TIMEOUT_MS }));
  if (taken && !taken.ok) return paymentError(taken.refusal);

  // Reserved up front so that concurrent calls cannot all spend the same balance.
  // FREE/unpriced agents pass through.
  const credit = taken
    ? { ok: true as const, holdId: null }
    : await reserveCredit(
        userId,
        agent.pricingModel,
        agent.unitPriceUsd,
        stream ? STREAM_TIMEOUT_MS : TIMEOUT_MS
      );
  if (!credit.ok) {
    const insufficient = credit.reason === "insufficient_credit";
    logGatewayRejection({
      route: ROUTE,
      reason: credit.reason,
      status: insufficient ? 402 : 503,
      apiKeyId: keyRecord?.id,
      userId,
      agentSlug: slug,
      requiredUsd: credit.requiredUsd,
      ...(insufficient ? { balanceUsd: credit.balanceUsd, heldUsd: credit.heldUsd } : {}),
    });
    if (!insufficient) {
      return openaiError(
        "Your credit could not be checked. Nothing was charged; try again.",
        "server_error",
        503
      );
    }
    return openaiError(
      `Insufficient credit: '${slug}' costs $${credit.requiredUsd} per call but your balance is ${describeBalance(credit)}. Add credit to continue.`,
      "insufficient_quota",
      402,
      {
        code: "insufficient_quota",
        // Not for a stream, which the payment could not be used for.
        headers: offer && !stream ? paymentRequiredHeaders(offer) : undefined,
      }
    );
  }

  const ctx: GatewayContext = {
    quote:agentMeter(agent),
    slug,
    // A2A requires a client-generated id on every Message; `kind` is its discriminator.
    message: { kind: "message", messageId: newRpcId(), role: "user", parts },
    agent: { ...agent, endpointUrl: agent.endpointUrl },
    apiKeyId: keyRecord?.id ?? null,
    userId,
    holdId: credit.holdId,
    payment: taken ? taken.payment : null,
    relay: paymentRelay(agent, req.headers),
    signal: req.signal,
  };

  return stream
    ? streamCompletion(ctx, parsed.data.stream_options?.include_usage === true)
    : sendCompletion(ctx);
}
