import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { applyCharge, reserveModelCredit } from "@/lib/billing";
import { tokenCharge, reservation, withinBudget } from "./prices";
import type { ActiveModel } from "./registry";

export type Principal = { id: string; userId: string; rateLimit: number | null };
export type Counters = { prompt_tokens: number; completion_tokens: number; total_tokens: number };
export type Refusal = { status: number; code: string; param?: string; message: string };
export type Source = "api" | "playground";
const txLimits = { maxWait: 10_000, timeout: 15_000 };
const reviewWindow = 5 * 60_000;
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

type Start = {
  key: Principal;
  source: Source;
  target: ActiveModel;
  stream: boolean;
  maxTokens: number;
  idempotencyKey: string | null;
  body: unknown;
  reject?: Refusal;
};

export type ActiveCall = Pick<Start, "target" | "maxTokens"> & {
  id: string;
  userId: string;
  holdId: string | null;
  ceiling: string;
  started: number;
};

export type Claim = { id: string; error: Refusal; recorded?: false } | { id: string; call: ActiveCall };

export async function beginCall(input: Start): Promise<Claim> {
  const { key, source, target, maxTokens, stream } = input;
  const { model, price, route, rates } = target;
  const id = randomUUID();
  const dedupeKey = input.idempotencyKey && digest([key.id, source, "chat", input.idempotencyKey]);
  const fingerprint = dedupeKey ? digest([price.id, input.body]) : null;
  const ceiling = reservation(rates, model.contextTokens, maxTokens);
  try {
    return await prisma.$transaction(async (tx) => {
      // Serialize publication/pause with the admission check, never with a
      // network call. Once admitted, this request keeps its original quote.
      const current = await tx.$queryRaw<{ id: string }[]>`
        SELECT m.id FROM "GatewayModel" m JOIN "PriceRevision" p ON p."modelId" = m.id
        WHERE m.id = ${model.id} AND m.enabled AND m.version = ${model.version}
          AND p.id = ${price.id} AND p.version = m.version
          AND p."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') FOR SHARE OF m`;
      if (!current.length)
        return {
          id,
          recorded: false as const,
          error: {
            status: 409,
            code: "quote_changed",
            message: "Refresh the target and confirm its current price.",
          },
        };
      const valid = await tx.apiKey.findFirst({
        where: { id: key.id, userId: key.userId, revokedAt: null },
        select: { id: true },
      });
      if (!valid)
        return {
          id,
          recorded: false as const,
          error: { status: 401, code: "key_revoked", message: "Invalid API key." },
        };
      await tx.invocation.create({
        data: {
          id,
          modelId: model.id,
          apiKeyId: key.id,
          userId: key.userId,
          status: 202,
          taskState: "working",
          protocol: "OPENAI_COMPAT",
          source,
          collector: "platform",
          priceRef: price.id,
          quotedUsd: ceiling,
          streaming: stream,
          dedupeKey,
          fingerprint,
        },
      });
      const credit = input.reject
        ? { ok: false, holdId: null }
        : await reserveModelCredit(tx, key.userId, Number(ceiling), reviewWindow);
      const deadline = new Date(Date.now() + reviewWindow);
      await tx.settlement.create({
        data: {
          invocationId: id,
          revisionId: price.id,
          holdId: credit.holdId,
          state: credit.ok ? "RESERVED" : "DECLINED",
          deadline,
        },
      });
      if (!credit.ok) {
        const error = input.reject ?? {
          status: 402,
          code: "insufficient_credit",
          message: `Insufficient available credit for a $${ceiling} reservation.`,
        };
        await tx.invocation.update({
          where: { id },
          data: { status: error.status, taskState: "rejected", errorCode: error.code, finishedAt: new Date() },
        });
        return { id, error };
      }
      await tx.routeAttempt.create({ data: { invocationId: id, routeId: route.id } });
      return {
        id,
        call: { id, target, maxTokens, started: Date.now(), userId: key.userId, holdId: credit.holdId, ceiling },
      };
    }, txLimits);
  } catch (error) {
    if (dedupeKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const prior = await prisma.invocation.findUnique({
        where: { dedupeKey },
        select: { id: true, fingerprint: true },
      });
      if (prior) {
        const same = prior.fingerprint === fingerprint;
        return {
          id: prior.id,
          error: {
            status: 409,
            code: same ? "already_submitted" : "idempotency_conflict",
            message: same
              ? "Already submitted. See the original request ID."
              : "This key was used for a different request or price.",
          },
        };
      }
    }
    console.error("[model] admission failed", { id });
    return {
      id,
      recorded: false,
      error: { status: 503, code: "credit_unavailable", message: "Unable to confirm credit. No call was sent." },
    };
  }
}

type Completion = {
  status: number;
  errorCode?: string;
  usage?: Counters;
  firstByteMs?: number;
  upstreamRef?: string;
  reportedCostUsd?: number;
};

// All completion paths (including cancel and timeout) compete for the
// same RESERVED row. The winner commits usage, debit and release together.
export async function finishCall(call: ActiveCall, result: Completion) {
  const { id: invocationId, holdId, userId, target, ceiling } = call;
  const { usage, status, errorCode, firstByteMs, upstreamRef } = result;
  const latencyMs = Date.now() - call.started;
  const completed = status === 200 && !errorCode;
  const verified =
    !!usage &&
    usage.prompt_tokens > 0 &&
    usage.completion_tokens > 0 &&
    usage.completion_tokens <= call.maxTokens &&
    usage.total_tokens === usage.prompt_tokens + usage.completion_tokens &&
    usage.total_tokens <= target.model.contextTokens;
  const amount =
    usage && verified ? tokenCharge(target.rates, usage.prompt_tokens, usage.completion_tokens) : null;
  const cost =
    usage && verified
      ? tokenCharge(
          { input: target.route.inputCostUsd.toFixed(6), output: target.route.outputCostUsd.toFixed(6) },
          usage.prompt_tokens,
          usage.completion_tokens
        )
      : null;

  return prisma.$transaction(async (tx) => {
    const won = await tx.settlement.updateMany({
      where: { invocationId, state: "RESERVED" },
      data: { state: "RELEASED" },
    });
    if (!won.count) return "duplicate" as const;
    let problem = completed && (!amount || !withinBudget(amount, ceiling)) ? "usage_unverified" : undefined;
    if (completed && holdId) {
      const valid = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "CreditHold"
        WHERE id = ${holdId} AND "userId" = ${userId} AND "amountUsd" = ${ceiling}::numeric
        AND "expiresAt" > clock_timestamp() FOR UPDATE`;
      if (!valid.length) problem = "reservation_expired";
    }
    const state = problem ? "REVIEW" : completed ? "SETTLED" : "RELEASED";
    const billedUsd = state === "SETTLED" ? amount : null;
    await tx.settlement.update({ where: { invocationId }, data: { state } });
    await tx.invocation.update({
      where: { id: invocationId },
      data: {
        status,
        taskState: completed ? "completed" : status === 499 ? "cancelled" : "failed",
        errorCode: errorCode ?? null,
        finishedAt: new Date(),
        latencyMs,
        billedUsd,
        costUsd: cost,
      },
    });
    await tx.routeAttempt.update({
      where: { invocationId_sequence: { invocationId, sequence: 1 } },
      data: {
        errorCode: problem ?? errorCode,
        latencyMs,
        firstByteMs,
        upstreamRef,
        reportedCostUsd: result.reportedCostUsd,
      },
    });
    if (usage)
      await tx.usageRecord.create({
        data: {
          invocationId,
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          verified,
        },
      });
    if (!problem) {
      await applyCharge(tx, invocationId, { userId, holdId, billedUsd: Number(billedUsd ?? 0) });
    } else {
      console.warn("[model] settlement review", { invocationId, problem });
    }
    return state;
  }, txLimits);
}

// No retroactive debit. Unknown outcomes and missing usage get a bounded
// reconciliation window. Preserve evidence after returning the reservation.
export async function sweepSettlements(userId?: string) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ invocationId: string; state: string; holdId: string | null }>>`
      SELECT s."invocationId",s.state,s."holdId" FROM "Settlement" s
      JOIN "Invocation" i ON s."invocationId" = i.id
      WHERE s.state IN ('RESERVED','REVIEW') AND s.deadline <= now() AT TIME ZONE 'UTC'
      ${userId ? Prisma.sql`AND i."userId" = ${userId}` : Prisma.empty}
      ORDER BY s.deadline LIMIT 50 FOR UPDATE OF s SKIP LOCKED`;
    for (const { invocationId, state, holdId } of rows) {
      await tx.settlement.update({ where: { invocationId }, data: { state: "RELEASED" } });
      await applyCharge(tx, invocationId, { holdId });
      if (state === "RESERVED") {
        await tx.invocation.update({
          where: { id: invocationId },
          data: {
            status: 504,
            errorCode: "outcome_unknown",
            taskState: "unknown",
            finishedAt: new Date(),
          },
        });
        await tx.routeAttempt.updateMany({ where: { invocationId }, data: { errorCode: "outcome_unknown" } });
      }
    }
    return rows.length;
  }, txLimits);
}

// Keep ledger links and dedupe tombstones. Only the supplier reference
// and the body digest fall under the 90-day operational retention policy.
export async function pruneGatewayMetadata() {
  const before = new Date(Date.now() - 90 * 86_400_000);
  const [attempts, requests] = await prisma.$transaction([
    prisma.routeAttempt.updateMany({
      where: { createdAt: { lt: before }, upstreamRef: { not: null } },
      data: { upstreamRef: null },
    }),
    prisma.invocation.updateMany({
      where: { createdAt: { lt: before }, fingerprint: { not: null } },
      data: { fingerprint: null },
    }),
  ]);
  return attempts.count + requests.count;
}
