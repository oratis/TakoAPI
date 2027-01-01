import { agreesToQuote, agentMeter, quoteChanged, type SessionGrant } from "@/lib/gateway/agent";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { a2aRequest, a2aStream } from "@/lib/a2a";
import { authenticateApiKey, gatewayRateLimit } from "@/lib/apikey";
import { checkRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { logGatewayRejection } from "@/lib/gatewayLog";
import { buildMessage, messageBodySchema } from "@/app/v1/a2aMessage";
import {
  computeBilledUsd,
  describeBalance,
  isBillableOutcome,
  meterInvocation,
  reserveCredit,
  settleInvocation,
  startInvocation,
} from "@/lib/billing";
import { x402Offer } from "@/lib/x402/config";
import { streamingNotPayable, x402IpLimit, x402Request } from "@/lib/x402/gateway";
import { asCharged, paymentRelay, paymentTerms } from "@/lib/x402/upstream";

// Streaming gateway — A2A message/stream passthrough over SSE.
// Note: behind a Global HTTPS LB + serverless NEG, SSE can be throttled; prefer
// the direct Cloud Run URL for streaming. See docs/.../03-technical-architecture.md §8.
const TIMEOUT_MS = 120_000;
const ROUTE = "/v1/agents/[slug]/stream";

// A2A reports failures inside the stream, over an HTTP 200, so the response status
// alone cannot tell a served call from a failed one. The bytes are relayed verbatim, those
// of an A2A 1.0 agent once in 0.3 form; this only *observes* them, so a stream that carries
// a JSON-RPC error, or whose task ends in a state such as `failed`, is recorded as such and
// billed nothing — which is what the docs promise (messages/en.json
// `Docs.limitsBillingFailures`) and what the OpenAI shim already does with the same frames.
const EVENT_BOUNDARY = /\r\n\r\n|\n\n|\r\r/;

type Frame = { rpcError: boolean; state: string | null };

/** Null for a frame that carries neither a result nor an error: a heartbeat, or no JSON-RPC at all. */
function readFrame(raw: string): Frame | null {
  const data = raw
    .split(/\r\n|\n|\r/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .join("");
  if (!data || data === "[DONE]") return null;
  try {
    const envelope = JSON.parse(data);
    if (!envelope || typeof envelope !== "object") return null;
    const { result, error } = envelope;
    if (!result) return error ? { rpcError: true, state: null } : null;
    const state = result.status?.state;
    return { rpcError: false, state: typeof state === "string" ? state : null };
  } catch {
    return null;
  }
}

export async function agentStream(req: NextRequest, slug: string, grant?: SessionGrant) {
  const suppliedKey = req.headers.get("authorization") || req.headers.get("x-api-key");
  const keyRecord = grant?.key ?? await authenticateApiKey(suppliedKey);
  const unauthenticated = () => {
    logGatewayRejection({ route: ROUTE, reason: "unauthenticated", status: 401, agentSlug: slug });
    return Response.json({ error: "Invalid or missing API key" }, { status: 401 });
  };
  const x402 = x402Request(req.headers);
  // A key that does not work is told so, rather than being told how else to pay.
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
      agentSlug: slug,
    });
    return rateLimitResponse(rl.retryAfterMs);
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
      kind: true, name: true, healthStatus: true, protocols: true, securitySchemes: true, streaming: true,
    },
  });
  if (row && (quoteChanged(row,req.headers) ||
      grant && (!agreesToQuote(row,grant) || !row.streaming))) {
    return Response.json({ error: "This offer is no longer available. Refresh and confirm the price." }, { status: 409 });
  }
  const agent = row && asCharged(row);
  const offer = agent && x402 && x402Offer(x402.config, agent, "message");
  // One payment buys one answer that is either good or not charged. A stream is neither
  // until it is over, by which time the caller has it. So only a key gets past this point.
  if (offer && (!keyRecord || x402?.signature)) {
    const { status, error, detail, headers } = streamingNotPayable(slug);
    return Response.json({ error, detail }, { status, headers });
  }
  if (!keyRecord) return unauthenticated();
  if (!agent) return Response.json({ error: "Agent not found" }, { status: 404 });
  if (!agent.endpointUrl) {
    return Response.json(
      { error: "This agent is an open-source project, not an invokable endpoint" },
      { status: 400 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const text =
    typeof body?.text === "string"
      ? body.text
      : typeof body?.message === "string"
        ? body.message
        : "";
  // This route has only ever forwarded text. An agent that charges for itself is paid in the
  // metadata of a message that names its task, so it gets the message as the caller wrote it.
  const relay = paymentRelay(agent, req.headers);
  const whole = relay.open ? messageBodySchema.safeParse(body) : null;
  const message = (whole?.success && buildMessage(whole.data)) || (text.trim() ? buildMessage({ text }) : null);

  // As on the message route: do not call the agent, and charge for it, without a question.
  if (!message) {
    return Response.json({ error: "Empty message", detail: 'Send { "text": "..." } with content.' }, { status: 400 });
  }

  const request = a2aRequest(agent.a2aVersion, "stream", message);

  // Reserve the price before the (billable) upstream call, so concurrent calls cannot all
  // spend the same balance. FREE/unpriced agents pass through. Last step before the call:
  // every return between here and the metering below would strand the reservation.
  const credit = await reserveCredit(
    keyRecord.userId,
    agent.pricingModel,
    agent.unitPriceUsd,
    TIMEOUT_MS
  );
  if (!credit.ok) {
    const insufficient = credit.reason === "insufficient_credit";
    logGatewayRejection({
      route: ROUTE,
      reason: credit.reason,
      status: insufficient ? 402 : 503,
      apiKeyId: keyRecord.id,
      userId: keyRecord.userId,
      agentSlug: slug,
      requiredUsd: credit.requiredUsd,
      ...(insufficient ? { balanceUsd: credit.balanceUsd, heldUsd: credit.heldUsd } : {}),
    });
    if (!insufficient) {
      return Response.json(
        { error: "Credit check unavailable", detail: "Your credit could not be checked. Nothing was charged; try again." },
        { status: 503, headers: { "Retry-After": "1" } }
      );
    }
    return Response.json(
      {
        error: "Insufficient credit",
        detail: `This agent costs $${credit.requiredUsd} per call; your balance is ${describeBalance(credit)}. Add credit to continue.`,
        balanceUsd: credit.balanceUsd,
        heldUsd: credit.heldUsd,
        requiredUsd: credit.requiredUsd,
      },
      { status: 402 }
    );
  }

  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);

  const meterBase = {
    ...agentMeter(agent,grant),
    streaming: true,
    apiKeyId: keyRecord.id,
    userId: keyRecord.userId,
    agentId: agent.id,
    protocol: "A2A" as const,
    holdId: credit.holdId,
  };
  const trace = { "X-Request-Id": meterBase.requestId };

  let upstream: Response;
  try {
    upstream = await fetch(agent.endpointUrl, {
      method: "POST",
      headers: { ...relay.request, ...request.headers },
      body: request.body,
      signal: ctrl.signal,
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
    return Response.json({ error: "Agent unreachable" }, { status: 502, headers: trace });
  }

  const relayed = relay.response(upstream);
  if (relay.open && upstream.status === 402) {
    const terms = paymentTerms(await upstream.json().catch(() => null));
    clearTimeout(timer);
    await meterInvocation({
      ...meterBase,
      status: 402,
      latencyMs: Date.now() - started,
      errorCode: "UPSTREAM_PAYMENT_REQUIRED",
      billedUsd: 0,
    });
    return Response.json(terms, { status: 402, headers: { ...relayed, ...trace } });
  }

  // Upstream answered but there is nothing to stream — record the failure and bill
  // nothing. (Previously the charge had already been written by this point, so the
  // caller got a 502 with a paid-for, status-200 Invocation row behind it.)
  if (!upstream.body) {
    clearTimeout(timer);
    await meterInvocation({
      ...meterBase,
      status: 502,
      latencyMs: Date.now() - started,
      errorCode: "NO_STREAM_BODY",
      billedUsd: 0,
    });
    return Response.json({ error: "Agent did not return a stream" }, { status: 502, headers: trace });
  }

  // An agent that does not implement `message/stream` answers HTTP 200 with a plain
  // JSON-RPC body. It has a body, so the guard above passes; it has no `data:` lines
  // and no blank-line boundary, so `readFrame` never runs and the relay reached
  // `done` with rpcError === false — scoring a non-answer as a completed stream and
  // charging the full unit price. Require the declared content type instead.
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
    return Response.json({ error: "Agent did not return a stream" }, { status: 502, headers: trace });
  }

  // Open the invocation now, unpriced, so a stream that dies mid-flight still counts
  // in the denominator; the charge is decided when the stream actually terminates.
  const invocationId = await startInvocation({
    ...meterBase,
    status: upstream.status,
    latencyMs: Date.now() - started,
    billedUsd: 0,
  });

  let settled = false;
  // The last state the agent reported; what the task ended as, once the stream is over.
  let taskState: string | null = null;
  const settle = async (status: number, errorCode: string | null) => {
    if (settled) return;
    settled = true;
    // Only a stream that ran to completion, over a non-error response, with a task that
    // did not fail or stop to ask for something, is billable.
    const billedUsd = isBillableOutcome({ status, errorCode, taskState })
      ? computeBilledUsd(agent.pricingModel, agent.unitPriceUsd)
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

  // Pass the upstream SSE through; clear the abort timer when it ends.
  const reader = a2aStream(agent.a2aVersion, upstream.body).getReader();
  const decoder = new TextDecoder();
  let sniffBuffer = "";
  let rpcError = false;
  // An upstream that declares text/event-stream and then closes without ever
  // emitting a JSON-RPC event delivered nothing, however many `: ping` heartbeats it
  // sent. Billing keys off this so an empty 200 body cannot be scored as a successful call.
  let sawEvent = false;
  // The current event outgrew the buffer. It cannot be read any more, but it was relayed.
  let oversized = false;
  const abandon = async () => {
    reader.cancel().catch(() => {});
    clearTimeout(timer);
    await settle(499, "CLIENT_DISCONNECTED");
  };
  const out = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearTimeout(timer);
          // Settle BEFORE closing. `controller.close()` ends the HTTP response, and
          // Cloud Run may stop giving this instance CPU the moment it does, so a
          // debit awaited afterwards can be lost — leaving the caller with a
          // complete answer and the Invocation row stuck unpriced. This is the only
          // path that charges.
          await settle(
            rpcError || !sawEvent ? 502 : upstream.status,
            rpcError ? "UPSTREAM_ERROR" : sawEvent ? null : "NO_STREAM_CONTENT"
          );
          controller.close();
          return;
        }
        // Relay first, then inspect a copy: observation must never delay or alter
        // the bytes the caller receives.
        controller.enqueue(value);
        sniffBuffer += decoder.decode(value, { stream: true });
        let boundary = EVENT_BOUNDARY.exec(sniffBuffer);
        while (boundary) {
          const frame = readFrame(sniffBuffer.slice(0, boundary.index));
          if (frame || oversized) sawEvent = true;
          oversized = false;
          if (frame?.rpcError) rpcError = true;
          if (frame?.state) taskState = frame.state;
          sniffBuffer = sniffBuffer.slice(boundary.index + boundary[0].length);
          boundary = EVENT_BOUNDARY.exec(sniffBuffer);
        }
        // An event with a large file in it, or a malformed upstream that never emits a
        // boundary, must not grow this buffer without bound.
        if (sniffBuffer.length > 64_000) {
          sniffBuffer = sniffBuffer.slice(-8_000);
          oversized = true;
        }
      } catch (err) {
        // Upstream broke mid-stream, or TIMEOUT_MS aborted it. The caller did not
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
  if (req.signal.aborted) void abandon();
  else req.signal.addEventListener("abort", () => void abandon(), { once: true });

  return new Response(out, {
    status: upstream.status,
    headers: {
      ...relayed,
      "X-Request-Id": invocationId ?? meterBase.requestId,
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
