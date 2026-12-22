import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { captureOrder, getOrder } from "@/lib/paypal";
import { applyTopUp } from "@/lib/billing";
import { logPayment } from "@/lib/payments/log";

// Platform fee on a top-up, as a percent of the gross amount. 0 = none.
export function topUpFeePct(): number {
  const n = Number(process.env.TAKO_TOPUP_FEE_PCT);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The fee on one top-up in USD, rounded to cents. Fixed on the intent when it is opened. */
export function topUpFeeUsd(grossUsd: number): string {
  return (grossUsd * (topUpFeePct() / 100)).toFixed(2);
}

export type CreditOutcome = "credited" | "already" | "failed";

// Capture an approved PayPal order and credit the buyer's balance — gross as a
// TOPUP entry plus an optional TOPUP_FEE so the ledger nets to what they keep.
//
// The browser-return path, the webhook (which PayPal retries) and the reconciler all
// call this. PayPal lets one capture through, and `applyTopUp` lets one credit through,
// so a second call is a no-op ("already"). Attributes to the order's intent; for an order
// placed before intents existed, to its custom_id (the userId set at creation), falling
// back to fallbackUserId (the session, on the return path).
export async function captureAndCredit(
  orderId: string,
  fallbackUserId?: string | null
): Promise<CreditOutcome> {
  const seen = await prisma.ledgerEntry.findFirst({
    where: { type: "TOPUP", providerRef: orderId },
    select: { id: true },
  });
  if (seen) return "already";

  let cap;
  try {
    cap = await captureOrder(orderId);
  } catch (err) {
    // Usually a concurrent return+webhook: PayPal lets only one capture win and answers
    // the other ORDER_ALREADY_CAPTURED. It is also what we get when the money was taken
    // earlier but the credit never got written. Either way, if PayPal has the payment,
    // carry on: applyTopUp decides which caller gets to credit it.
    cap = await getOrder(orderId).then((order) => order.paid, () => null);
    if (!cap) {
      console.error("[topup] capture call failed and nothing was credited", {
        orderId,
        err: err instanceof Error ? err.message : String(err),
      });
      return "failed";
    }
  }
  // Past this point PayPal has (or may have) taken the buyer's money, so every exit
  // that does not credit them is a real discrepancy. These used to be bare
  // `return "failed"`s: no ledger row, no log, nothing to reconcile against.
  if (cap.status !== "COMPLETED") {
    // Most likely a PENDING capture (e.g. an eCheck that settles later). We only
    // subscribe to CHECKOUT.ORDER.APPROVED, so it is the reconciler that finds out.
    console.error("[topup] captured order is not COMPLETED — buyer not credited", {
      orderId,
      captureId: cap.captureId,
      status: cap.status,
      amountUsd: cap.amountUsd,
    });
    return "failed";
  }

  const gross = cap.amountUsd;
  if (!(gross > 0)) {
    console.error("[topup] captured payment has a non-positive amount", {
      orderId,
      captureId: cap.captureId,
      amountUsd: gross,
    });
    return "failed";
  }

  try {
    const intent = await paypalIntent(orderId, cap.customId || fallbackUserId, gross);
    if (!intent) {
      console.error("[topup] captured payment cannot be attributed to a user", {
        orderId,
        captureId: cap.captureId,
        amountUsd: gross,
      });
      return "failed";
    }
    const wrongAmount = !new Prisma.Decimal(gross).equals(intent.amountUsd);
    if (wrongAmount || (cap.customId && cap.customId !== intent.userId)) {
      logPayment("ERROR", "payment_mismatch", {
        reason: wrongAmount ? "amount" : "user",
        rail: "PAYPAL",
        intentId: intent.id,
        providerRef: orderId,
        captureId: cap.captureId,
        expectedUsd: Number(intent.amountUsd),
        paidUsd: gross,
      });
      return "failed";
    }
    const balance = await applyTopUp(intent.id, {
      providerRef: orderId,
      note: `PayPal ${cap.captureId ?? orderId}`,
    });
    return balance === null ? "already" : "credited";
  } catch (err) {
    console.error("[topup] money captured but crediting failed", {
      orderId,
      captureId: cap.captureId,
      grossUsd: gross,
      err: err instanceof Error ? err.message : String(err),
    });
    return "failed";
  }
}

/**
 * The intent behind a PayPal order. Orders approved around the deploy that introduced
 * intents have none, so one is recorded now; the unique index on the order id keeps two
 * callers from recording (and crediting) it twice.
 */
async function paypalIntent(orderId: string, userId: string | null | undefined, grossUsd: number) {
  const where = { rail_providerRef: { rail: "PAYPAL" as const, providerRef: orderId } };
  const existing = await prisma.paymentIntent.findUnique({ where });
  if (existing || !userId) return existing;
  return prisma.paymentIntent.upsert({
    where,
    create: {
      userId,
      rail: "PAYPAL",
      providerRef: orderId,
      amountUsd: grossUsd,
      feeUsd: topUpFeeUsd(grossUsd),
      status: "PENDING",
    },
    update: {},
  });
}
