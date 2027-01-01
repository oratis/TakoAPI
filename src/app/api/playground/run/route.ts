import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { gatewayRateLimit, touchLastUsed } from "@/lib/apikey";
import { checkRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { privateJson, sameOrigin } from "@/lib/gateway/access";
import { runModel } from "@/lib/gateway/chat";
import { readJson } from "@/lib/gateway/adapter";
import { beginCall, type Principal } from "@/lib/gateway/settlement";
import { playgroundEnabled, modelIdPattern, resolveModel } from "@/lib/gateway/registry";
import { agentQuote } from "@/lib/gateway/catalog";
import { usdPattern } from "@/lib/gateway/prices";
import { agentMessage } from "@/app/v1/agents/[slug]/message/handler";
import { agentStream } from "@/app/v1/agents/[slug]/stream/handler";

const requestSchema = z.strictObject({
  target: z.string().min(1).max(160),
  keyId: z.string().min(1).max(128),
  revision: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/),
  cap: z.string().regex(usdPattern),
  message: z.string().trim().min(1).max(4000),
  maxTokens: z.int().positive().optional(),
  stream: z.boolean().default(false),
  request: z.uuid(),
});

// A rejected interactive attempt needs a link to its log, without
// increasing the Agent's public execution counter or creating a debit.
async function recordRefusal(
  req: NextRequest,
  response: Response,
  key: Principal,
  input: z.infer<typeof requestSchema>,
  model: boolean
) {
  const { status } = response;
  if (response.headers.has("X-Request-Id") || ![402, 409, 429, 503].includes(status)) return response;
  try {
    if (status === 429) {
      const limit = await checkRateLimit(req, { key: `gw-log:${key.id}`, max: 5, windowMs: 60_000, perIp: false });
      if (!limit.ok) return response;
    }
    const { target, stream } = input;
    if (model) {
      const active = await resolveModel(target, key.userId);
      if (!active) return response;
      const result = await beginCall({
        key,
        source: "playground",
        target: active,
        stream,
        maxTokens: Math.min(input.maxTokens ?? 1024, active.model.maxOutputTokens),
        idempotencyKey: input.request,
        body: input,
        reject: { status, code: "rate_limited", message: "Too many requests" },
      });
      if ("error" in result && result.error.status === status) response.headers.set("X-Request-Id", result.id);
    } else {
      const row = await prisma.agent.findFirst({
        where: { slug: target, status: "APPROVED", kind: "HOSTED" },
        select: {
          id: true,
          endpointUrl: true,
          pricingModel: true,
          unitPriceUsd: true,
          paymentMode: true,
          a2aVersion: true,
        },
      });
      if (!row) return response;
      const { price, revision } = agentQuote(row);
      const log = await prisma.invocation.create({
        data: {
          agentId: row.id,
          userId: key.userId,
          apiKeyId: key.id,
          protocol: "A2A",
          source: "playground",
          streaming: stream,
          status,
          taskState: "rejected",
          finishedAt: new Date(),
          unitsBilled: 0,
          priceRef: revision,
          quotedUsd: price.amount,
          collector: price.unit === "upstream" ? "upstream" : "platform",
          errorCode:
            status === 402
              ? "insufficient_credit"
              : status === 409
                ? "quote_changed"
                : status === 429
                  ? "rate_limited"
                  : "credit_unavailable",
        },
        select: { id: true },
      });
      response.headers.set("X-Request-Id", log.id);
    }
  } catch {
    console.warn("[playground] could not store rejection", { status });
  }
  return response;
}

export async function POST(req: NextRequest) {
  if (!playgroundEnabled()) return privateJson({ error: "Playground paused" }, 503);
  if (!sameOrigin(req)) return privateJson({ error: "Invalid request origin" }, 403);
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return privateJson({ error: "Sign in first" }, 401);
  const parsed = requestSchema.safeParse(req.body ? await readJson(req.body, 32_768).catch(() => null) : null);
  if (!parsed.success)
    return privateJson({ error: "Invalid request", field: parsed.error.issues[0].path.join(".") }, 400);
  const { target, keyId, revision, cap, message, stream, maxTokens, request } = parsed.data;
  const key = await prisma.apiKey.findFirst({
    where: { id: keyId, userId, revokedAt: null },
    select: { id: true, userId: true, rateLimit: true },
  });
  if (!key) return privateJson({ error: "Key unavailable" }, 403);
  touchLastUsed(key.id);
  // Build a new request. In particular, never relay session cookies, bearer
  // tokens, x402 credentials or browser-supplied forwarding headers.
  const headers = {
    "Content-Type": "application/json",
    "X-Tako-Price-Revision": revision,
    "X-Tako-Max-USD": cap,
    "Idempotency-Key": request,
    ...(Number(cap) === 0 ? { "X-Tako-Free-Only": "1" } : {}),
  };
  if (
    modelIdPattern.test(target) &&
    !(await prisma.agent.findUnique({ where: { slug: target }, select: { id: true } }))
  ) {
    const limit = await checkRateLimit(req, {
      key: `gw:${key.id}`,
      windowMs: 60_000,
      max: gatewayRateLimit(key),
      perIp: false,
    });
    if (!limit.ok) {
      const limited = rateLimitResponse(limit.retryAfterMs);
      limited.headers.set("Cache-Control", "private, no-store");
      return recordRefusal(req, limited, key, parsed.data, true);
    }
    return runModel(
      new Request(req.url, { method: "POST", headers, signal: req.signal }),
      {
        model: target,
        messages: [{ role: "user", content: message }],
        stream,
        max_tokens: maxTokens,
        ...(stream && { stream_options: { include_usage: true } }),
      },
      key,
      "playground"
    );
  }
  if (maxTokens !== undefined) return privateJson({ error: "Unsupported Agent parameter" }, 400);
  const internal = new NextRequest(req.url, {
    method: "POST",
    headers,
    signal: req.signal,
    body: JSON.stringify({ text: message }),
  });
  const response = await (stream ? agentStream : agentMessage)(internal, target, { key, revision, cap });
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  return recordRefusal(req, response, key, parsed.data, false);
}
