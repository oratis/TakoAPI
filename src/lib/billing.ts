import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import type { AgentProtocol, PricingModel, X402Status } from "@prisma/client";

// Phase 3 billing — metering + prepaid-credit ledger. The gateway records every
// call and, when it has a cost, debits the caller's balance against an immutable
// ledger. PayPal top-up (src/lib/paypal.ts + /api/billing/topup) credits balances
// via `applyTopUp`; corrections by an admin go through src/lib/creditAdjustment.ts.
// See docs/agent-marketplace/03-technical-architecture.md §5–6 and 04-data-model.md §2.

/**
 * USD charge for one gateway call given the agent's pricing. Groundwork:
 * token-accurate metering isn't wired yet, so `units` defaults to 1 (per
 * call/task). Callers should pass a successful call only — bill 0 on failure.
 */
export function computeBilledUsd(pricingModel: PricingModel, unitPriceUsd: unknown, units = 1): number {
  if (pricingModel === "FREE") return 0;
  const price = unitPriceUsd == null ? 0 : Number(unitPriceUsd);
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Number((price * units).toFixed(6));
}

// A2A task states that mean the caller did not get what they paid for: the task ended
// without a result, or it stopped to ask for something before doing the work. `unknown`
// is the spec's "the state cannot be determined", which is not evidence of a result.
const UNBILLABLE_TASK_STATES = new Set([
  "failed",
  "rejected",
  "canceled",
  "cancelled",
  "input-required",
  "auth-required",
  "unknown",
  "unspecified",
]);

/**
 * Whether a finished gateway call may be charged. The one place that decides it, shared
 * by every route, so they cannot drift apart on what "a failed call is free" means.
 *
 * An agent reports a failed task as HTTP 200 with a well-formed result whose
 * `status.state` says so; the status code and `errorCode` alone score that as a success.
 *
 * `submitted` and `working` stay billable: the agent accepted the task and is running
 * it. So does a reply with no state at all (a plain A2A Message). States are compared in
 * both spellings in use, `input-required` and the protobuf `TASK_STATE_INPUT_REQUIRED`.
 */
export function isBillableOutcome(outcome: {
  status: number;
  errorCode?: string | null;
  taskState?: string | null;
}): boolean {
  if (outcome.errorCode || outcome.status >= 400) return false;
  if (!outcome.taskState) return true;
  const state = outcome.taskState
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/^task-state-/, "");
  return !UNBILLABLE_TASK_STATES.has(state);
}

export type MeterInput = {
  requestId?: string;
  streaming?: boolean;
  source?: string;
  collector?: string;
  priceRef?: string;
  quotedUsd?: string;
  apiKeyId?: string | null;
  userId?: string | null;
  agentId: string;
  protocol: AgentProtocol;
  status: number;
  latencyMs?: number | null;
  taskState?: string | null;
  errorCode?: string | null;
  units?: number;
  billedUsd?: number;
  /** Reservation from `reserveCredit`, released in the same transaction as the charge. */
  holdId?: string | null;
};

/** True when this input actually moves money (and so must not be fire-and-forget). */
function isBilled(input: MeterInput): boolean {
  return (input.billedUsd ?? 0) > 0 && !!input.userId;
}

/**
 * Limits for the transactions that charge. An instance has very few connections
 * (src/lib/prisma.ts), so under load a charge may have to queue for one; giving up after
 * the 2s/5s defaults means a call that was served and never paid for.
 */
const CHARGE_TX = { maxWait: 10_000, timeout: 15_000 } as const;

/**
 * Release a finished call's reservation and charge it (when it has a cost). Runs inside
 * the caller's transaction, so nobody can observe the credit both spent and still
 * reserved, nor neither.
 *
 * Deleting the `CreditHold` row is what entitles us to lower `heldUsd`: if the hold
 * expired and `releaseExpiredHolds` got there first, nothing is lowered twice, and the
 * charge still stands.
 */
export async function applyCharge(
  tx: Prisma.TransactionClient,
  invocationId: string,
  input: Pick<MeterInput, "holdId" | "userId" | "billedUsd">
): Promise<void> {
  if (input.holdId) {
    await tx.$executeRaw`
      WITH released AS (
        DELETE FROM "CreditHold" WHERE "id" = ${input.holdId} RETURNING "userId", "amountUsd"
      )
      UPDATE "CreditBalance" AS b SET "heldUsd" = b."heldUsd" - released."amountUsd"
      FROM released WHERE b."userId" = released."userId"`;
  }
  const billedUsd = input.billedUsd ?? 0;
  if (billedUsd > 0 && input.userId) {
    await tx.ledgerEntry.create({
      data: { userId: input.userId, type: "DEBIT", amountUsd: -billedUsd, invocationId },
    });
    await tx.creditBalance.upsert({
      where: { userId: input.userId },
      create: { userId: input.userId, balanceUsd: -billedUsd },
      update: { balanceUsd: { decrement: billedUsd } },
    });
  }
}

/**
 * Write the Invocation row, bump the agent's call count, and — when the call has a
 * cost — write the matching DEBIT ledger entry and decrement the caller's credit
 * balance, all in a single transaction so the ledger and balance stay consistent.
 *
 * Rejects on failure. Callers decide whether that's fatal; see `debitInvocation`
 * (money path, awaited) and `meterInvocation` (telemetry, fire-and-forget).
 */
async function writeInvocation(input: MeterInput, x402?: X402Outcome): Promise<void> {
  const units = input.units ?? 1;
  const billedUsd = input.billedUsd ?? 0;
  await prisma.$transaction(async (tx) => {
    const inv = await tx.invocation.create({
      data: {
        ...(input.requestId && { id: input.requestId }),
        streaming: input.streaming,
        source: input.source,
        collector: x402 ? "x402" : input.collector,
        priceRef: input.priceRef,
        quotedUsd: input.quotedUsd,
        finishedAt: new Date(),
        apiKeyId: input.apiKeyId ?? null,
        userId: input.userId ?? null,
        agentId: input.agentId,
        protocol: input.protocol,
        status: input.status,
        latencyMs: input.latencyMs ?? null,
        taskState: input.taskState ?? null,
        unitsBilled: units,
        billedUsd: billedUsd > 0 ? billedUsd : null,
        errorCode: input.errorCode ?? null,
      },
      select: { id: true },
    });
    if (x402) {
      await tx.x402Payment.update({
        where: { id: x402.paymentId },
        data: {
          status: x402.status,
          txHash: x402.txHash ?? null,
          errorReason: x402.errorReason ?? null,
          settledAt: x402.status === "SETTLED" ? new Date() : null,
          invocationId: inv.id,
        },
      });
    } else {
      await applyCharge(tx, inv.id, input);
    }
    // Last, because every caller of this agent contends for this one row.
    await tx.agent.update({ where: { id: input.agentId }, data: { callsCount: { increment: 1 } } });
  }, CHARGE_TX);
}

/**
 * The money path: record + charge one billed invocation. **Callers must `await`
 * this before returning the gateway response.**
 *
 * Why awaiting matters: Cloud Run allocates CPU per request by default, so a
 * promise still pending when the response is flushed is not guaranteed to run —
 * the instance can be throttled or reclaimed and the debit disappears together
 * with its Invocation row (both live in one transaction). Every such loss is
 * revenue served for free with no record of it. Awaiting costs one Cloud SQL
 * round-trip (unix socket, single-digit ms) and makes the charge deterministic.
 *
 * Never throws — a failed debit must not turn a served call into a 500 — but,
 * unlike the old silent `catch {}`, it logs so the loss is visible in Cloud
 * Logging instead of vanishing.
 */
export async function debitInvocation(input: MeterInput): Promise<void> {
  try {
    await writeInvocation(input);
  } catch (err) {
    console.error("[billing] debit failed — call served but not charged", {
      agentId: input.agentId,
      userId: input.userId ?? null,
      apiKeyId: input.apiKeyId ?? null,
      billedUsd: input.billedUsd ?? 0,
      status: input.status,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Telemetry path: record an invocation that costs nothing (rejected, failed, or a
 * FREE/unpriced agent). Safe to fire-and-forget — losing one of these loses a data
 * point, not money. Await it when the input carries a `holdId`: a lost release keeps the
 * caller's credit reserved until the hold expires.
 *
 * If handed a billed input anyway it delegates to `debitInvocation`, so a caller
 * that forgets the distinction still charges correctly; the caller is just not
 * awaiting, which is the hazard this split exists to remove.
 */
export async function meterInvocation(input: MeterInput): Promise<void> {
  if (isBilled(input)) return debitInvocation(input);
  try {
    await writeInvocation(input);
  } catch (err) {
    console.error("[billing] metering failed", {
      agentId: input.agentId,
      status: input.status,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/** What became of the x402 payment a call was made with. See src/lib/x402. */
export type X402Outcome = {
  paymentId: string;
  status: Exclude<X402Status, "CLAIMED">;
  txHash?: string | null;
  errorReason?: string | null;
};

/**
 * Record a call that was paid for with x402, and what became of the payment, in one
 * transaction. No credit is touched and no ledger entry written: the money moved on the
 * chain, between wallets, and the payer may not have an account here at all.
 *
 * `Invocation.billedUsd` keeps its meaning, "what the caller was charged for this call",
 * whichever way they paid. So for these rows it is the price once the payment is SETTLED and
 * null otherwise, and the ledger check has to leave them out:
 *
 *   Σ billedUsd over invocations without an X402Payment = -Σ DEBIT
 *
 * Never throws. If the write is lost the payment stays CLAIMED, and the reconciler
 * (src/lib/x402/reconcile.ts) reads its fate from the chain.
 */
export async function recordX402Call(input: MeterInput, x402: X402Outcome): Promise<void> {
  try {
    await writeInvocation({ ...input, billedUsd: x402.status === "SETTLED" ? input.billedUsd : 0 }, x402);
  } catch (err) {
    console.error("[billing] x402 call not recorded — left for the reconciler", {
      agentId: input.agentId,
      paymentId: x402.paymentId,
      paymentStatus: x402.status,
      txHash: x402.txHash ?? null,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Open an Invocation row for a *streaming* call, before any bytes are relayed.
 *
 * A stream cannot be priced when its headers arrive — the upstream can still fail,
 * time out, or return nothing — but if we waited until it ended to record anything
 * at all, a stream cut short would leave no trace and the success rate computed
 * from `Invocation` would silently exclude its own failures. So the row is created
 * up front, unpriced (`billedUsd = null`), and `settleInvocation` finishes it.
 *
 * Returns the row id, or null when the write failed — `settleInvocation` falls back
 * to creating the row at the end in that case. Never throws.
 */
export async function startInvocation(input: MeterInput): Promise<string | null> {
  try {
    const inv = await prisma.$transaction(async (tx) => {
      const created = await tx.invocation.create({
        data: {
          ...(input.requestId && { id: input.requestId }),
          streaming: true,
          source: input.source,
          priceRef: input.priceRef,
          quotedUsd: input.quotedUsd,
          collector: input.collector,
          apiKeyId: input.apiKeyId ?? null,
          userId: input.userId ?? null,
          agentId: input.agentId,
          protocol: input.protocol,
          status: input.status,
          latencyMs: input.latencyMs ?? null,
          // An open stream has headers but no answer yet. Settlement replaces
          // this marker, including with null for a successful plain Message.
          taskState: input.taskState ?? "working",
          unitsBilled: input.units ?? 1,
          billedUsd: null,
          errorCode: input.errorCode ?? null,
        },
        select: { id: true },
      });
      await tx.agent.update({ where: { id: input.agentId }, data: { callsCount: { increment: 1 } } });
      return created;
    });
    return inv.id;
  } catch (err) {
    console.error("[billing] failed to open streaming invocation", {
      agentId: input.agentId,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Close out a streaming invocation once the stream actually terminates: final
 * status, latency and errorCode, plus — when the stream completed successfully —
 * the DEBIT ledger entry and balance decrement, in one transaction.
 *
 * Updates the row opened by `startInvocation` rather than writing a second one, so
 * a stream is still exactly one Invocation and one `callsCount` increment. When the
 * opening write failed (`invocationId === null`) it falls back to `debitInvocation`,
 * which creates the row from scratch.
 *
 * Never throws. Note this runs *after* the response headers were flushed, so on
 * Cloud Run it needs CPU that is only guaranteed with `--no-cpu-throttling`.
 */
export async function settleInvocation(
  invocationId: string | null,
  input: MeterInput
): Promise<void> {
  if (!invocationId) return debitInvocation({ ...input, streaming: true });
  const billedUsd = input.billedUsd ?? 0;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.invocation.update({
        where: { id: invocationId },
        data: {
          finishedAt: new Date(),
          status: input.status,
          latencyMs: input.latencyMs ?? null,
          taskState: input.taskState ?? null,
          unitsBilled: input.units ?? 1,
          billedUsd: billedUsd > 0 ? billedUsd : null,
          errorCode: input.errorCode ?? null,
        },
      });
      await applyCharge(tx, invocationId, input);
    }, CHARGE_TX);
  } catch (err) {
    console.error("[billing] failed to settle streaming invocation", {
      invocationId,
      agentId: input.agentId,
      userId: input.userId ?? null,
      billedUsd,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Credit a paid top-up: the only way a `PaymentIntent` becomes SETTLED. Returns the new
 * balance in USD, or null when it had been credited already.
 *
 * The provider's webhook, its redeliveries, the buyer's return and the reconciler all end
 * up here, possibly at the same moment, and unlike a PayPal capture a crypto checkout has
 * nothing at the provider that lets only one of them through. So the status change that
 * entitles us to pay out, both ledger entries and the balance are one statement: whoever
 * flips the intent credits it, everybody else matches no row, and a crash leaves either
 * all of it or nothing. It is not an interactive transaction because the losers would
 * wait for the row lock on a pooled connection (see `tryHold`).
 *
 * EXPIRED and FAILED intents can still be settled. The caller has just seen the provider
 * report the money as received, and our own bookkeeping does not outrank that.
 *
 * The amounts come from the intent. Callers must have checked them against what the
 * provider says was paid.
 */
export async function applyTopUp(
  intentId: string,
  paid: {
    providerRef: string;
    note: string;
    asset?: string | null;
    network?: string | null;
    txHash?: string | null;
  }
): Promise<number | null> {
  const rows = await prisma.$queryRaw<{ balanceUsd: Prisma.Decimal }[]>`
    WITH settled AS (
      UPDATE "PaymentIntent"
      SET "status" = 'SETTLED',
          "settledAt" = now() AT TIME ZONE 'UTC',
          "updatedAt" = now() AT TIME ZONE 'UTC',
          "providerRef" = ${paid.providerRef},
          "asset" = ${paid.asset ?? null},
          "network" = ${paid.network ?? null},
          "txHash" = ${paid.txHash ?? null}
      WHERE "id" = ${intentId} AND "status" IN ('CREATED', 'PENDING', 'EXPIRED', 'FAILED')
      RETURNING "userId", "amountUsd", "feeUsd"
    ), entries AS (
      INSERT INTO "LedgerEntry" ("id", "userId", "type", "amountUsd", "note", "providerRef", "createdAt")
      SELECT ${randomUUID()}, "userId", 'TOPUP'::"LedgerType", "amountUsd", ${paid.note},
             ${paid.providerRef}, now() AT TIME ZONE 'UTC'
      FROM settled
      UNION ALL
      SELECT ${randomUUID()}, "userId", 'TOPUP_FEE'::"LedgerType", -"feeUsd", 'Top-up fee',
             ${paid.providerRef}, now() AT TIME ZONE 'UTC'
      FROM settled WHERE "feeUsd" > 0
    )
    INSERT INTO "CreditBalance" ("userId", "balanceUsd", "updatedAt")
    SELECT "userId", "amountUsd" - "feeUsd", now() AT TIME ZONE 'UTC' FROM settled
    ON CONFLICT ("userId") DO UPDATE
      SET "balanceUsd" = "CreditBalance"."balanceUsd" + EXCLUDED."balanceUsd",
          "updatedAt" = EXCLUDED."updatedAt"
    RETURNING "balanceUsd"`;
  return rows[0] ? Number(rows[0].balanceUsd) : null;
}

/** Current credit balance in USD (0 if no balance row yet). */
export async function getBalance(userId: string): Promise<number> {
  const cb = await prisma.creditBalance.findUnique({ where: { userId } });
  return cb ? Number(cb.balanceUsd) : 0;
}

/**
 * Lowest credit balance (USD) a user may reach before billed calls are rejected.
 * Default 0 — no overdraft. Set TAKO_CREDIT_FLOOR_USD negative to extend a small
 * overdraft (e.g. "-1"), or positive to require headroom. Unset / non-numeric → 0.
 */
export function creditFloorUsd(): number {
  const n = Number(process.env.TAKO_CREDIT_FLOOR_USD);
  return Number.isFinite(n) ? n : 0;
}

/** How long a reservation outlives the longest the upstream call may take. */
const HOLD_GRACE_MS = 60_000;

export type CreditReservation =
  | { ok: true; holdId: string | null }
  | {
      ok: false;
      reason: "insufficient_credit";
      balanceUsd: number;
      /** Part of the balance reserved by this user's other calls still running. */
      heldUsd: number;
      requiredUsd: number;
      floorUsd: number;
    }
  | { ok: false; reason: "credit_unavailable"; requiredUsd: number };

/**
 * Set aside `usd` of a user's credit, if they have it. Returns the hold id, or null when
 * the balance minus what is already held cannot cover it (or there is no balance row).
 *
 * One statement, so check and reservation cannot be separated: concurrent calls queue on
 * the balance row and Postgres re-evaluates the WHERE against the updated row when each
 * one gets its turn. It is deliberately not an interactive transaction, which would sit
 * on a pooled connection while waiting for that lock and starve the charges.
 */
async function tryHold(
  userId: string,
  usd: number,
  floorUsd: number,
  ttlMs: number,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma
): Promise<string | null> {
  const amount = new Prisma.Decimal(usd);
  const rows = await db.$queryRaw<{ id: string }[]>`
    WITH reserved AS (
      UPDATE "CreditBalance" SET "heldUsd" = "heldUsd" + ${amount}::numeric
      WHERE "userId" = ${userId}
        AND "balanceUsd" - "heldUsd" - ${amount}::numeric >= ${new Prisma.Decimal(floorUsd)}::numeric
      RETURNING "userId"
    )
    INSERT INTO "CreditHold" ("id", "userId", "amountUsd", "expiresAt")
    SELECT ${randomUUID()}, "userId", ${amount}::numeric, now() + ${ttlMs}::int * interval '1 millisecond'
    FROM reserved
    RETURNING "id"`;
  return rows[0]?.id ?? null;
}

/** Give back credit held by calls whose instance died before settling. */
async function releaseExpiredHolds(userId: string, db: Pick<Prisma.TransactionClient, "$executeRaw"> = prisma): Promise<void> {
  await db.$executeRaw`
    WITH expired AS (
      DELETE FROM "CreditHold" WHERE "userId" = ${userId} AND "expiresAt" <= now()
      RETURNING "amountUsd"
    )
    UPDATE "CreditBalance" SET "heldUsd" = "heldUsd" - (SELECT SUM("amountUsd") FROM expired)
    WHERE "userId" = ${userId} AND EXISTS (SELECT 1 FROM expired)`;
}

// Claim the idempotency key, reserve and open a model attempt in one
// transaction. A database failure must not be mistaken for a zero balance.
export async function reserveModelCredit(tx: Prisma.TransactionClient, userId: string, usd: number, ttlMs: number) {
  if (!Number.isFinite(usd) || usd < 0) throw new RangeError("Invalid reservation");
  if (usd === 0) return {ok: true, holdId: null};
  const floor = creditFloorUsd();
  await releaseExpiredHolds(userId, tx);
  if (-usd >= floor) await tx.creditBalance.createMany({ data: { userId }, skipDuplicates: true });
  const holdId = await tryHold(userId, usd, floor, ttlMs + HOLD_GRACE_MS, tx);
  return {ok: !!holdId, holdId};
}

/**
 * Credit gate for the gateway: reserve the price of one call BEFORE contacting the
 * upstream, so that calls running at the same time cannot all spend the same balance.
 * FREE agents and zero-price calls pass without touching the DB (`holdId: null`).
 *
 * The charge itself can only land after the upstream answers, because a failed call is
 * free. Merely reading the balance here left that whole interval open: ten concurrent
 * calls with funds for one all passed, and all ten were served. `heldUsd` counts against
 * what can be spent while `balanceUsd` and the ledger stay untouched, so
 * `balanceUsd = Σ ledger` and `heldUsd = Σ CreditHold` both hold at every instant.
 *
 * Every `ok: true` with a `holdId` must be settled by passing that id to
 * `debitInvocation`, `meterInvocation` or `settleInvocation`. If the instance dies first,
 * the hold expires and is swept the next time it stands in the way of a call.
 *
 * Fails closed: a paid call that cannot be reserved is refused (`credit_unavailable`,
 * a retryable 503). Contention is precisely what a burst produces, so letting those
 * calls through would reopen the overdraft. This costs no availability in a real outage,
 * since the API key lookup needs the same database.
 */
export async function reserveCredit(
  userId: string | null | undefined,
  pricingModel: PricingModel,
  unitPriceUsd: unknown,
  upstreamTimeoutMs: number
): Promise<CreditReservation> {
  const requiredUsd = computeBilledUsd(pricingModel, unitPriceUsd);
  if (requiredUsd <= 0) return { ok: true, holdId: null }; // FREE or unpriced — nothing to bill
  if (!userId) return { ok: true, holdId: null }; // unattributable; the debit is skipped too
  const floorUsd = creditFloorUsd();
  const hold = () => tryHold(userId, requiredUsd, floorUsd, upstreamTimeoutMs + HOLD_GRACE_MS);
  try {
    let holdId = await hold();
    if (!holdId) {
      // Try again even when this sweep found nothing: a concurrent call may have swept
      // the same holds a moment ago, after our first attempt had already been refused.
      await releaseExpiredHolds(userId);
      holdId = await hold();
    }
    if (!holdId) {
      const row = await prisma.creditBalance.findUnique({ where: { userId } });
      if (!row && -requiredUsd >= floorUsd) {
        // Never topped up, but an overdraft is allowed: give the hold a row to live on.
        await prisma.creditBalance.createMany({ data: { userId }, skipDuplicates: true });
        holdId = await hold();
      }
      if (!holdId) {
        return {
          ok: false,
          reason: "insufficient_credit",
          balanceUsd: Number(row?.balanceUsd ?? 0),
          heldUsd: Number(row?.heldUsd ?? 0),
          requiredUsd,
          floorUsd,
        };
      }
    }
    return { ok: true, holdId };
  } catch (err) {
    console.error("[billing] could not reserve credit — call refused", {
      userId,
      requiredUsd,
      err: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: "credit_unavailable", requiredUsd };
  }
}

/** The caller's balance in words, naming reserved credit so a 402 beside a healthy balance makes sense. */
export function describeBalance(credit: { balanceUsd: number; heldUsd: number }): string {
  return credit.heldUsd > 0
    ? `$${credit.balanceUsd}, of which $${credit.heldUsd} is reserved by calls still running`
    : `$${credit.balanceUsd}`;
}
