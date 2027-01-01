import { agreesToQuote, agentMeter, quoteChanged, type SessionGrant } from "@/lib/gateway/agent";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { a2aAnswer, a2aRequest } from "@/lib/a2a";
import { authenticateApiKey, gatewayRateLimit } from "@/lib/apikey";
import { buildMessage, messageBodySchema } from "@/app/v1/a2aMessage";
import { checkRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { logGatewayRejection } from "@/lib/gatewayLog";
import {
  computeBilledUsd,
  debitInvocation,
  describeBalance,
  isBillableOutcome,
  meterInvocation,
  reserveCredit,
} from "@/lib/billing";
import { x402Offer } from "@/lib/x402/config";
import {
  finishPayment,
  paymentRequired,
  paymentRequiredHeaders,
  takePayment,
  x402IpLimit,
  x402Request,
  type Refusal,
} from "@/lib/x402/gateway";
import { asCharged, paymentRelay, paymentTerms } from "@/lib/x402/upstream";

// Unified gateway — A2A passthrough. Authenticate with an API key, route to the
// agent's endpoint, meter the call. See docs/agent-marketplace/03-technical-architecture.md §2.
const TIMEOUT_MS = 30_000;
const ROUTE = "/v1/agents/[slug]/message";

function obj(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function refused({ status, error, detail, headers }: Refusal) {
  return NextResponse.json({ error, detail }, { status, headers });
}

export async function agentMessage(req: NextRequest, slug: string, grant?: SessionGrant) {
  const suppliedKey = req.headers.get("authorization") || req.headers.get("x-api-key");
  const keyRecord = grant?.key ?? await authenticateApiKey(suppliedKey);
  const unauthenticated = () => {
    logGatewayRejection({ route: ROUTE, reason: "unauthenticated", status: 401, agentSlug: slug });
    return NextResponse.json({ error: "Invalid or missing API key" }, { status: 401 });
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
      grant && (!agreesToQuote(row,grant)))) {
    return Response.json({ error: "This offer is no longer available. Refresh and confirm the price." }, { status: 409 });
  }
  const agent = row && asCharged(row);
  const offer = agent && x402 && x402Offer(x402.config, agent, "message");
  const paying = offer && x402?.signature ? { offer, signature: x402.signature } : null;
  // Past this line there is a key or a payment. `reserveCredit` does not refuse a call that
  // belongs to nobody, so nothing further down would. Asked before the body is looked at: a
  // price can be had without composing a valid request. Free agents still need a key, which
  // is what limits their use.
  if (!keyRecord && !paying) return offer ? refused(paymentRequired(offer)) : unauthenticated();
  if (!agent) return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  if (!agent.endpointUrl) {
    return NextResponse.json(
      { error: "This agent is an open-source project, not an invokable endpoint" },
      { status: 400 }
    );
  }

  const parsed = messageBodySchema.safeParse((await req.json().catch(() => null)) ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue.path.join(".");
    return NextResponse.json(
      { error: "Invalid request body", detail: path ? `${path}: ${issue.message}` : issue.message },
      { status: 400 }
    );
  }

  // An empty message is rejected here rather than forwarded: the upstream would be called
  // — and the caller billed — for a request that asks the agent nothing.
  const message = buildMessage(parsed.data);
  if (!message) {
    return NextResponse.json(
      {
        error: "Empty message",
        detail: 'Send { "text": "..." } or an A2A { "message": { "parts": [...] } } with content.',
      },
      { status: 400 }
    );
  }

  // Either claim the caller's payment or reserve the price from their credit, never both.
  // Last step before the (billable) upstream call: every return between here and the
  // metering below would use the payment up, or strand the reservation, for nothing.
  const userId = keyRecord?.userId ?? null;
  const taken =
    paying &&
    (await takePayment(req, paying.offer, paying.signature, { userId, upstreamTimeoutMs: TIMEOUT_MS }));
  if (taken && !taken.ok) return refused(taken.refusal);

  // Reserved up front so that concurrent calls cannot all spend the same balance.
  // FREE/unpriced agents pass through.
  const credit = taken
    ? { ok: true as const, holdId: null }
    : await reserveCredit(userId, agent.pricingModel, agent.unitPriceUsd, TIMEOUT_MS);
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
      return NextResponse.json(
        { error: "Credit check unavailable", detail: "Your credit could not be checked. Nothing was charged; try again." },
        { status: 503, headers: { "Retry-After": "1" } }
      );
    }
    return NextResponse.json(
      {
        error: "Insufficient credit",
        detail: `This agent costs $${credit.requiredUsd} per call; your balance is ${describeBalance(credit)}. Add credit to continue.`,
        balanceUsd: credit.balanceUsd,
        heldUsd: credit.heldUsd,
        requiredUsd: credit.requiredUsd,
      },
      { status: 402, headers: offer ? paymentRequiredHeaders(offer) : undefined }
    );
  }

  const relay = paymentRelay(agent, req.headers);
  let relayed: Record<string, string> = {};

  const request = a2aRequest(agent.a2aVersion, "send", relay.message(message));

  const started = Date.now();
  let status = 502;
  let upstream: unknown = null;
  let errorCode: string | null = null;
  let taskState: string | null = null;
  let unreachable = false;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(agent.endpointUrl, {
      method: "POST",
      headers: { ...relay.request, ...request.headers },
      body: request.body,
      signal: ctrl.signal,
    });
    status = res.status;
    relayed = relay.response(res);
    upstream = a2aAnswer(agent.a2aVersion, await res.json().catch(() => null));
    const envelope = obj(upstream);
    const result = obj(envelope?.result);
    if (relay.open && status === 402) {
      upstream = paymentTerms(upstream);
      errorCode = "UPSTREAM_PAYMENT_REQUIRED";
    } else if (!envelope) {
      // No parseable JSON-RPC envelope: HTML from a proxy, an empty body, or the
      // abort landing mid-read (res.json() rejects and the `.catch` above swallows
      // it). Without this the call kept HTTP 200 with a null errorCode, so it was
      // charged full price and the caller was handed the literal body `null`.
      status = 502;
      errorCode = ctrl.signal.aborted ? "UPSTREAM_TIMEOUT" : "UPSTREAM_BAD_RESPONSE";
      unreachable = true;
    } else if (!result) {
      // JSON-RPC reports failures over HTTP 200, and `{"result":null}` or a proxy's own
      // `{"status":"ok"}` is no answer either. The caller still gets the envelope unchanged,
      // but it is not a served call and must not be charged for.
      errorCode = envelope.error ? "UPSTREAM_RPC_ERROR" : "UPSTREAM_BAD_RESPONSE";
    } else {
      const state = obj(result?.status)?.state;
      if (typeof state === "string") taskState = state;
    }
  } catch {
    errorCode = "UPSTREAM_UNREACHABLE";
    unreachable = true;
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Date.now() - started;

  const billable = isBillableOutcome({ status, errorCode, taskState });
  const call = {
    apiKeyId: keyRecord?.id,
    userId,
    agentId: agent.id,
    protocol: "A2A" as const,
    status,
    latencyMs,
    taskState,
    errorCode,
  };
  let headers = relayed;
  if (taken) {
    const paid = await finishPayment(taken.payment, call, billable);
    if (!paid.ok) return refused(paid.refusal);
    headers = paid.headers;
  } else {
    // Complete the metering write before the dashboard reloads usage for this response.
    const billedUsd = billable ? computeBilledUsd(agent.pricingModel, agent.unitPriceUsd) : 0;
    const meter = { ...call, billedUsd, holdId: credit.holdId, ...agentMeter(agent,grant) };
    headers = {...headers,"X-Request-Id":meter.requestId};
    if (billedUsd > 0) {
      await debitInvocation(meter);
    } else {
      await meterInvocation(meter);
    }
  }

  if (unreachable) {
    return NextResponse.json({ error: "Agent unreachable" }, { status: 502, headers });
  }
  return NextResponse.json(upstream, { status, headers });
}
