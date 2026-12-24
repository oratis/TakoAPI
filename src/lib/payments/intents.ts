import { randomUUID } from "node:crypto";
import { Prisma, type PaymentRail } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Highest credit balance a top-up may lead to, on any rail. US rules exempt closed-loop
 * prepaid access only up to $2,000 a day; see docs/09-web3-crypto-payments.md §7.
 */
export const MAX_BALANCE_USD = 2000;

/** PayPal lets an order be paid for some hours. One nobody has paid by now never will be. */
export const PAYPAL_UNPAID_GONE_MS = 12 * 3_600_000;

/** Statuses in which the buyer may still pay. */
export const OPEN_STATUSES = ["CREATED", "PENDING"] as const;

/**
 * Record a top-up before any provider hears of it. Returns the intent id, or null when it
 * could take the balance above MAX_BALANCE_USD.
 *
 * Payments still open count as if they had arrived. The limit cannot be applied later,
 * when the money is already here, and otherwise a handful of checkouts opened side by side
 * would each look fine. They stop counting once they are closed. The reconciler touches
 * `updatedAt` of every open one on each run, so one it has not looked at for a day means that
 * it is not running, and must not block the buyer for good.
 *
 * The lock and the insert are separate statements on purpose: the second one takes a new
 * snapshot, so it sees what a concurrent request inserted while this one was waiting.
 */
export async function openIntent(order: {
  userId: string;
  rail: PaymentRail;
  amountUsd: string;
  feeUsd: string;
}): Promise<string | null> {
  const { userId, rail } = order;
  const amount = new Prisma.Decimal(order.amountUsd);
  const fee = new Prisma.Decimal(order.feeUsd);
  const [, rows] = await prisma.$transaction([
    prisma.$queryRaw`SELECT 1 AS "locked" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`,
    prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO "PaymentIntent" ("id", "userId", "rail", "amountUsd", "feeUsd", "createdAt", "updatedAt")
      SELECT ${randomUUID()}, ${userId}, ${rail}::"PaymentRail", ${amount}::numeric, ${fee}::numeric,
             now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
      WHERE ${amount}::numeric - ${fee}::numeric
        + COALESCE((SELECT "balanceUsd" FROM "CreditBalance" WHERE "userId" = ${userId}), 0)
        + COALESCE((
            SELECT SUM("amountUsd" - "feeUsd") FROM "PaymentIntent"
            WHERE "userId" = ${userId} AND "status" IN ('CREATED', 'PENDING')
              AND "updatedAt" > now() AT TIME ZONE 'UTC' - interval '1 day'
          ), 0) <= ${MAX_BALANCE_USD}::numeric
      RETURNING "id"`,
  ]);
  return rows[0]?.id ?? null;
}

/** The provider has the order; from here on the buyer can pay it. */
export async function markPending(id: string, providerRef: string): Promise<void> {
  await prisma.paymentIntent.updateMany({
    where: { id, status: "CREATED" },
    data: { status: "PENDING", providerRef },
  });
}

/** Close an intent that will not be paid. Never touches one that has been settled. */
export async function closeIntent(id: string, status: "FAILED" | "EXPIRED"): Promise<void> {
  await prisma.paymentIntent.updateMany({
    where: { id, status: { in: [...OPEN_STATUSES] } },
    data: { status },
  });
}

/**
 * A closed order turns out to have been paid, but the money has yet to clear. Only open
 * intents are looked at again, so leaving this one closed would lose the payment.
 */
export async function reopenIntent(id: string): Promise<void> {
  await prisma.paymentIntent.updateMany({
    where: { id, status: { in: ["EXPIRED", "FAILED"] } },
    data: { status: "PENDING" },
  });
}

/**
 * The same for a PayPal order that is about to be captured. Before and not after: if the
 * instance dies between taking the money and crediting it, only an open intent is looked at
 * again. It also means that a table we cannot write to stops us before the buyer has paid.
 * An old order stays closed: a return page reloaded days later would only raise an alert.
 */
export async function reopenPaypalOrder(orderId: string): Promise<void> {
  await prisma.paymentIntent.updateMany({
    where: {
      rail: "PAYPAL",
      providerRef: orderId,
      status: { in: ["EXPIRED", "FAILED"] },
      createdAt: { gt: new Date(Date.now() - PAYPAL_UNPAID_GONE_MS) },
    },
    data: { status: "PENDING" },
  });
}

/**
 * Settle an intent whose payment is in the ledger already. Only a revision from before
 * intents does that: it credits the order and leaves the intent open.
 */
export async function settleCredited(id: string): Promise<void> {
  await prisma.paymentIntent.updateMany({
    where: { id, status: { in: [...OPEN_STATUSES, "EXPIRED", "FAILED"] } },
    data: { status: "SETTLED", settledAt: new Date() },
  });
}

/** The buyer backed out on PayPal's page. If they go back and pay after all, it still settles. */
export async function closePaypalOrder(orderId: string, userId: string): Promise<void> {
  await prisma.paymentIntent.updateMany({
    where: { rail: "PAYPAL", providerRef: orderId, userId, status: { in: [...OPEN_STATUSES] } },
    data: { status: "EXPIRED" },
  });
}
