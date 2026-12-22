import { randomUUID } from "node:crypto";
import { Prisma, type PaymentIntent } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  CoinbaseError,
  getCheckout,
  refundCheckout,
  refundReason,
  type Checkout,
  type CoinbaseRefund,
} from "@/lib/payments/coinbase";
import { errorText, logPayment } from "@/lib/payments/log";

// Refunds of crypto top-ups (decision C5 in docs/09-web3-crypto-payments.md): within 24
// hours, only what is still unused, without the top-up fee, back to the wallet that paid.
//
// The order of events is what keeps this safe. The credit is taken first, so that it cannot
// be spent while the money is on its way out, and it is given back only once Coinbase has
// definitely not paid. A request whose outcome we do not know stays REQUESTED: it blocks
// any new refund of that payment, and asking again reuses the same idempotency key.

const REFUND_WINDOW_HOURS = 24;

/**
 * How long an unanswered attempt is left alone before the request may be repeated. Far
 * longer than a call to Coinbase can take, so two attempts never overlap.
 */
const RETRY_AFTER_MS = 2 * 60_000;

export type RefundOutcome =
  | { ok: true; status: "PENDING" | "COMPLETED"; refundedUsd: number }
  | {
      ok: false;
      reason:
        | "not_found"
        | "rail_not_refundable"
        | "not_paid"
        | "already_refunded"
        | "window_closed"
        | "nothing_unused"
        | "in_progress"
        | "refused" // Coinbase said no; the credit is back
        | "unknown"; // no usable answer; the credit stays taken
      refundedUsd?: number;
    };

/**
 * Refund a top-up, or find out how an earlier attempt ended. `maxUsd` limits the amount;
 * without it everything unused goes back. One top-up can be refunded once.
 */
export async function refundTopUp(intentId: string, maxUsd?: number): Promise<RefundOutcome> {
  const intent = await prisma.paymentIntent.findUnique({ where: { id: intentId } });
  if (!intent) return { ok: false, reason: "not_found" };
  if (intent.rail !== "COINBASE_CHECKOUT") return { ok: false, reason: "rail_not_refundable" };
  if (intent.refundStatus === "REQUESTED") return resume(intent);
  if (intent.refundStatus === "PENDING" || intent.refundStatus === "COMPLETED") {
    return { ok: true, status: intent.refundStatus, refundedUsd: Number(intent.refundedUsd) };
  }

  const refundKey = randomUUID();
  const claim = await takeCredit(intentId, refundKey, maxUsd);
  if (!claim) {
    const reason =
      intent.status === "REFUNDED" ? "already_refunded"
      : intent.status !== "SETTLED" ? "not_paid"
      : Date.now() - (intent.settledAt?.getTime() ?? 0) > REFUND_WINDOW_HOURS * 3_600_000 ? "window_closed"
      : "nothing_unused";
    return { ok: false, reason };
  }
  return send({ id: intentId, refundKey, ...claim }, true);
}

type Attempt = { id: string; refundKey: string; providerRef: string; refundedUsd: Prisma.Decimal };

/**
 * Take the unused part of a top-up out of the buyer's credit and mark the intent, in one
 * statement. Returns null when there is nothing to refund or someone else got there first.
 *
 * "Unused" is what the balance can spare, `balanceUsd - heldUsd`, up to what this top-up
 * added: credit reserved by a call still running is not ours to send away. The balance row
 * is locked before it is read, so a reservation or a charge at the same moment happens
 * entirely before or entirely after. Rounded down to cents, the API's smallest step.
 */
async function takeCredit(
  intentId: string,
  refundKey: string,
  maxUsd?: number
): Promise<{ providerRef: string; refundedUsd: Prisma.Decimal } | null> {
  const max = maxUsd === undefined ? null : new Prisma.Decimal(maxUsd);
  const rows = await prisma.$queryRaw<{ providerRef: string; refundedUsd: Prisma.Decimal }[]>`
    WITH credit AS (
      SELECT trunc(LEAST(b."balanceUsd" - b."heldUsd", p."amountUsd" - p."feeUsd", ${max}::numeric), 2) AS "unused"
      FROM "PaymentIntent" p JOIN "CreditBalance" b ON b."userId" = p."userId"
      WHERE p."id" = ${intentId}
        AND p."status" = 'SETTLED'
        AND (p."refundStatus" IS NULL OR p."refundStatus" = 'FAILED')
        AND p."settledAt" > now() AT TIME ZONE 'UTC' - ${REFUND_WINDOW_HOURS}::int * interval '1 hour'
      FOR UPDATE OF b
    ), claimed AS (
      UPDATE "PaymentIntent" p
      SET "refundStatus" = 'REQUESTED',
          "refundedUsd" = credit."unused",
          "refundKey" = ${refundKey},
          "refundAttempts" = 1,
          "refundRequestedAt" = now() AT TIME ZONE 'UTC',
          "refundRef" = NULL,
          "updatedAt" = now() AT TIME ZONE 'UTC'
      FROM credit
      WHERE p."id" = ${intentId}
        AND p."status" = 'SETTLED'
        AND (p."refundStatus" IS NULL OR p."refundStatus" = 'FAILED')
        AND credit."unused" >= 0.01
      RETURNING p."userId", p."providerRef", p."refundedUsd"
    ), taken AS (
      UPDATE "CreditBalance" b
      SET "balanceUsd" = b."balanceUsd" - claimed."refundedUsd", "updatedAt" = now() AT TIME ZONE 'UTC'
      FROM claimed WHERE b."userId" = claimed."userId"
    ), entry AS (
      INSERT INTO "LedgerEntry" ("id", "userId", "type", "amountUsd", "note", "providerRef", "createdAt")
      SELECT ${randomUUID()}, "userId", 'REFUND'::"LedgerType", -"refundedUsd",
             'Top-up refunded to the paying wallet', "providerRef", now() AT TIME ZONE 'UTC'
      FROM claimed
    )
    SELECT "providerRef", "refundedUsd" FROM claimed`;
  return rows[0] ?? null;
}

/**
 * Undo `takeCredit` after Coinbase definitely did not pay. The status change is what
 * entitles us to it, so it happens once however many callers hear the news.
 *
 * `attempts` is the attempt whose answer the caller is acting on. If somebody has repeated
 * the request since, that answer no longer settles the matter and nothing happens.
 */
async function giveBackCredit(intentId: string, refundKey: string, attempts?: number): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    WITH old AS (
      SELECT "id", "refundedUsd" FROM "PaymentIntent"
      WHERE "id" = ${intentId} AND "refundKey" = ${refundKey}
        AND "refundStatus" IN ('REQUESTED', 'PENDING')
        AND "refundAttempts" = COALESCE(${attempts ?? null}::int, "refundAttempts")
      FOR UPDATE
    ), released AS (
      UPDATE "PaymentIntent" p
      SET "refundStatus" = 'FAILED', "refundedUsd" = 0, "updatedAt" = now() AT TIME ZONE 'UTC'
      FROM old WHERE p."id" = old."id"
      RETURNING p."id", p."userId", p."providerRef", old."refundedUsd" AS "amount"
    ), returned AS (
      UPDATE "CreditBalance" b
      SET "balanceUsd" = b."balanceUsd" + released."amount", "updatedAt" = now() AT TIME ZONE 'UTC'
      FROM released WHERE b."userId" = released."userId"
    ), entry AS (
      INSERT INTO "LedgerEntry" ("id", "userId", "type", "amountUsd", "note", "providerRef", "createdAt")
      SELECT ${randomUUID()}, "userId", 'REFUND'::"LedgerType", "amount",
             'Refund did not go through, credit restored', "providerRef", now() AT TIME ZONE 'UTC'
      FROM released
    )
    SELECT "id" FROM released`;
  return rows.length > 0;
}

/** Ask Coinbase to pay out. Only the answer to the very first attempt can mean "no". */
async function send(attempt: Attempt, first: boolean): Promise<RefundOutcome> {
  const { id, refundKey, providerRef } = attempt;
  const refundedUsd = Number(attempt.refundedUsd);
  try {
    const refund = await refundCheckout(providerRef, refundedUsd.toFixed(2), refundKey);
    return outcome(await record(id, refundKey, refund), refundedUsd);
  } catch (err) {
    // After an attempt that got no answer, a refusal proves nothing: it may be refusing
    // precisely because the earlier one went through.
    const refused = first && err instanceof CoinbaseError && err.kind === "refused";
    if (refused && (await giveBackCredit(id, refundKey, 1))) {
      logPayment("ERROR", "refund_refused", { intentId: id, providerRef, refundedUsd, err: errorText(err) });
      return { ok: false, reason: "refused" };
    }
    logPayment("ERROR", "refund_unknown", { intentId: id, providerRef, refundedUsd, err: errorText(err) });
    return { ok: false, reason: "unknown", refundedUsd };
  }
}

/** Pick up a refund whose answer never came: look first, and only then ask again. */
async function resume(intent: PaymentIntent): Promise<RefundOutcome> {
  const refundedUsd = Number(intent.refundedUsd);
  const { id, refundKey, providerRef } = intent;
  if (!refundKey || !providerRef) return { ok: false, reason: "unknown", refundedUsd };

  let seen: RefundSighting;
  try {
    seen = await syncRefund(intent, await getCheckout(providerRef));
  } catch (err) {
    logPayment("ERROR", "refund_unknown", { intentId: id, providerRef, refundedUsd, err: errorText(err) });
    return { ok: false, reason: "unknown", refundedUsd };
  }
  if (seen !== "absent") return outcome(seen, refundedUsd);

  const { count } = await prisma.paymentIntent.updateMany({
    where: {
      id,
      refundKey,
      refundStatus: "REQUESTED",
      refundRequestedAt: { lt: new Date(Date.now() - RETRY_AFTER_MS) },
    },
    data: { refundAttempts: { increment: 1 }, refundRequestedAt: new Date() },
  });
  if (count === 0) return { ok: false, reason: "in_progress", refundedUsd };
  return send({ id, refundKey, providerRef, refundedUsd: intent.refundedUsd }, false);
}

type RefundSighting = "PENDING" | "COMPLETED" | "FAILED" | "absent" | "unclear";

function outcome(seen: RefundSighting, refundedUsd: number): RefundOutcome {
  if (seen === "PENDING" || seen === "COMPLETED") return { ok: true, status: seen, refundedUsd };
  if (seen === "FAILED") return { ok: false, reason: "refused" };
  return { ok: false, reason: "unknown", refundedUsd };
}

/** Bring our record of a refund in line with what a freshly fetched checkout shows. */
export async function syncRefund(intent: PaymentIntent, checkout: Checkout): Promise<RefundSighting> {
  const listed = checkout.refunds ?? [];
  const key = intent.refundKey;
  const mine = listed.filter((r) => key && (r.id === intent.refundRef || r.reason === refundReason(key)));
  const inFlight = intent.refundStatus === "REQUESTED" || intent.refundStatus === "PENDING";

  // Refunds started in the Coinbase dashboard send money out while the credit stays
  // spendable here. They also make an unanswered request of ours impossible to judge.
  if (listed.some((r) => !mine.includes(r) && r.status !== "FAILED")) {
    logPayment("ERROR", "refund_unrecorded", {
      intentId: intent.id,
      userId: intent.userId,
      providerRef: checkout.id,
      refunds: listed.map((r) => ({ id: r.id, amount: r.amount, status: r.status })),
    });
    if (inFlight && mine.length === 0) return "unclear";
  }
  if (!inFlight || !key) return "absent";
  const refund =
    mine.find((r) => r.status === "COMPLETED") ?? mine.find((r) => r.status !== "FAILED") ?? mine[0];
  return refund ? record(intent.id, key, refund) : "absent";
}

/** Write down what Coinbase says about our refund. Safe to repeat, in any order. */
async function record(intentId: string, refundKey: string, refund: CoinbaseRefund): Promise<RefundSighting> {
  switch (refund.status) {
    case "COMPLETED":
      await prisma.paymentIntent.updateMany({
        where: { id: intentId, refundKey, refundStatus: { in: ["REQUESTED", "PENDING"] } },
        data: {
          status: "REFUNDED",
          refundStatus: "COMPLETED",
          refundRef: refund.id,
          refundTxHash: refund.transactionHash ?? null,
        },
      });
      return "COMPLETED";
    case "FAILED":
      if (await giveBackCredit(intentId, refundKey)) {
        logPayment("ERROR", "refund_refused", { intentId, refundRef: refund.id, err: "refund FAILED" });
      }
      return "FAILED";
    case "PENDING":
      await prisma.paymentIntent.updateMany({
        where: { id: intentId, refundKey, refundStatus: "REQUESTED" },
        data: { refundStatus: "PENDING", refundRef: refund.id },
      });
      return "PENDING";
    default:
      return "unclear";
  }
}
