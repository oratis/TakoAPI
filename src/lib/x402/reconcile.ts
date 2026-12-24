import { Prisma } from "@prisma/client";
import type { X402Status } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { AuthorizationFate, ReadAuthorization } from "./chain";
import { X402_NETWORKS } from "./config";

// Finds out what became of payments the gateway lost track of: PENDING, where the
// facilitator could not say, and CLAIMED, where our own instance died between claiming the
// payment and recording the outcome.
//
// Reads neither X402_ENABLED nor X402_PAY_TO. Switching payments off has to leave this
// running, since the money of the calls before it may still be on its way (docs/09 §8).

/** Longer than a request can last, so that a call still running is never touched. */
const CLAIMED_GRACE_MS = 5 * 60_000;
/** Time for the transaction to reach the node we ask. */
const PENDING_GRACE_MS = 60_000;
/** An authorization lives an hour at most; past this, waiting longer will not help. */
const STUCK_AFTER_MS = 2 * 60 * 60_000;
const BATCH = 200;
const TIME_BUDGET_MS = 90_000;

const row = {
  id: true,
  network: true,
  asset: true,
  payer: true,
  nonce: true,
  payTo: true,
  amountUsd: true,
  status: true,
  txHash: true,
  userId: true,
  createdAt: true,
  validBefore: true,
} satisfies Prisma.X402PaymentSelect;
type Unresolved = Prisma.X402PaymentGetPayload<{ select: typeof row }>;

export type ReconcileSummary = {
  found: number;
  settled: number;
  void: number;
  failed: number;
  open: number;
  /** Open for far longer than the chain can take. Someone has to look. */
  stuck: number;
  errors: string[];
};

/**
 * Write down a payment's fate, once. Conditional on the status it was read with, in one
 * statement, so overlapping runs cannot count it twice. A call that was answered while its
 * payment was pending gets its price now; see `recordX402Call` for what billedUsd means.
 */
async function resolve(
  payment: Unresolved,
  status: Extract<X402Status, "SETTLED" | "VOID" | "FAILED">,
  outcome: { txHash: string | null; reason: string | null }
): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    WITH resolved AS (
      UPDATE "X402Payment"
      SET "status" = ${status}::"X402Status",
          "txHash" = COALESCE(${outcome.txHash}, "txHash"),
          "errorReason" = ${outcome.reason},
          "settledAt" = CASE WHEN ${status} = 'SETTLED' THEN now() AT TIME ZONE 'UTC' END
      WHERE "id" = ${payment.id} AND "status" = ${payment.status}::"X402Status"
      RETURNING "invocationId", "amountUsd"
    ), billed AS (
      UPDATE "Invocation" AS i SET "billedUsd" = resolved."amountUsd"
      FROM resolved WHERE i."id" = resolved."invocationId" AND ${status} = 'SETTLED'
    )
    SELECT COUNT(*)::int AS "count" FROM resolved`;
  return (rows[0]?.count ?? 0) > 0;
}

function log(severity: "INFO" | "WARNING" | "ERROR", message: string, payment: Unresolved, fields: Record<string, unknown>) {
  const { id, network, payer, userId, status, createdAt } = payment;
  console.log(
    JSON.stringify({
      severity,
      event: "x402_reconcile_payment",
      message,
      paymentId: id,
      network,
      payer,
      userId,
      was: status,
      amountUsd: Number(payment.amountUsd),
      createdAt,
      ...fields,
    })
  );
}

async function applyFate(payment: Unresolved, fate: AuthorizationFate, now: number, summary: ReconcileSummary) {
  const crashed = payment.status === "CLAIMED";
  if (fate.fate === "open") {
    summary.open++;
    if (now - payment.createdAt.getTime() > STUCK_AFTER_MS) {
      summary.stuck++;
      log("ERROR", "x402 payment cannot be resolved; look its nonce up on the chain", payment, { reason: fate.reason });
    }
    return;
  }
  if (fate.fate === "paid") {
    // For a crashed call nothing here proves that the buyer ever got the answer.
    const reason = crashed ? "settled_without_record" : null;
    if (!(await resolve(payment, "SETTLED", { txHash: fate.txHash, reason }))) return;
    summary.settled++;
    if (crashed) {
      log("ERROR", "x402 payment settled but its call was never recorded; the buyer may be owed a refund", payment, { txHash: fate.txHash });
    } else {
      log("INFO", "x402 payment confirmed", payment, { txHash: fate.txHash });
    }
    return;
  }
  if (!(await resolve(payment, crashed ? "VOID" : "FAILED", { txHash: null, reason: fate.reason }))) return;
  if (crashed) {
    summary.void++;
    log("WARNING", "x402 call did not finish; nothing was charged", payment, { reason: fate.reason });
  } else {
    summary.failed++;
    log("WARNING", "x402 call was answered but never paid for", payment, { reason: fate.reason });
  }
}

/** `readerFor` opens a chain reader for one network; it is called once per network needed. */
export async function reconcilePayments(
  readerFor: (network: (typeof X402_NETWORKS)[number]) => Promise<ReadAuthorization>
): Promise<ReconcileSummary> {
  const startedAt = Date.now();
  const payments = await prisma.x402Payment.findMany({
    where: {
      OR: [
        { status: "PENDING", createdAt: { lt: new Date(startedAt - PENDING_GRACE_MS) } },
        { status: "CLAIMED", createdAt: { lt: new Date(startedAt - CLAIMED_GRACE_MS) } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: BATCH,
    select: row,
  });
  const summary: ReconcileSummary = { found: payments.length, settled: 0, void: 0, failed: 0, open: 0, stuck: 0, errors: [] };

  // By the network each payment was made on, which is not necessarily the one configured now.
  for (const id of new Set(payments.map((p) => p.network))) {
    const network = X402_NETWORKS.find((n) => n.id === id);
    let read: ReadAuthorization;
    try {
      if (!network) throw new Error("unsupported network");
      read = await readerFor(network);
    } catch (err) {
      // The first line only: further down viem names the URL, which may contain a key.
      summary.errors.push(`${id}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
      continue;
    }
    for (const payment of payments.filter((p) => p.network === id)) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        summary.errors.push("ran out of time; the rest is left for the next run");
        return summary;
      }
      try {
        const fate = await read({
          asset: payment.asset,
          payer: payment.payer,
          nonce: payment.nonce,
          payTo: payment.payTo,
          amount: BigInt(payment.amountUsd.mul(1_000_000).toFixed(0)),
          claimedAt: payment.createdAt,
          validBefore: payment.validBefore,
        });
        await applyFate(payment, fate, startedAt, summary);
      } catch (err) {
        // One unreadable payment must not keep the others waiting.
        summary.errors.push(`${payment.id}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
      }
    }
  }
  return summary;
}
