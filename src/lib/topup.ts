import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { captureOrder, getOrder, type Capture } from "@/lib/paypal";
import { applyTopUp } from "@/lib/billing";
import { closeIntent, reopenIntent, reopenPaypalOrder, settleCredited } from "@/lib/payments/intents";
import { errorText, logPayment } from "@/lib/payments/log";
import { feeOn } from "@/lib/topUpFee";

// Platform fee on a top-up, as a percent of the gross amount. 0 = none.
export function topUpFeePct(): number {
  const n = Number(process.env.TAKO_TOPUP_FEE_PCT);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The fee on one top-up in USD, rounded to cents. Fixed on the intent when it is opened. */
export function topUpFeeUsd(grossUsd: number): string {
  return feeOn(grossUsd, topUpFeePct());
}

export type CreditOutcome =
  | "credited" // by this call
  | "already" // by an earlier one
  | "pending" // PayPal has the payment, but the money has not cleared; the reconciler follows up
  | "unpaid" // PayPal did not take the money after all, or has sent all of it back
  | "failed"; // we could not finish, or a human has to look

// Capture an approved PayPal order and credit the buyer's balance — gross as a
// TOPUP entry plus an optional TOPUP_FEE so the ledger nets to what they keep.
//
// The browser-return path and the webhook (which PayPal retries) both call this. PayPal
// lets one capture through, and `applyTopUp` lets one credit through, so a second call is
// a no-op ("already").
export async function captureAndCredit(
  orderId: string,
  fallbackUserId?: string | null
): Promise<CreditOutcome> {
  if (await inLedger(orderId)) return "already";
  await reopenPaypalOrder(orderId);

  let capture: Capture | null = null;
  let problem = "the reply shows no capture";
  try {
    capture = await captureOrder(orderId);
  } catch (err) {
    problem = errorText(err);
  }
  // A refusal is usually a concurrent return+webhook: PayPal lets only one capture win and
  // answers the other ORDER_ALREADY_CAPTURED. It is also what we get when the money was
  // taken earlier but the credit never got written. Either way, if PayPal has a capture,
  // carry on with that: applyTopUp decides which caller gets to credit it.
  capture ??= await getOrder(orderId).then((order) => order.capture, () => null);
  if (!capture) {
    console.error("[topup] capture call failed and nothing was credited", { orderId, err: problem });
    return "failed";
  }

  const outcome = await creditCapture(orderId, capture, fallbackUserId);
  if (outcome === "pending" || outcome === "unpaid") {
    logPayment("INFO", "payment_not_cleared", { rail: "PAYPAL", providerRef: orderId, captureId: capture.captureId, status: capture.status });
  }
  return outcome;
}

async function inLedger(orderId: string): Promise<boolean> {
  const entry = await prisma.ledgerEntry.findFirst({
    where: { type: "TOPUP", providerRef: orderId },
    select: { id: true },
  });
  return entry !== null;
}

/**
 * Act on what PayPal says about a capture. Credits only one that is COMPLETED. Attributes it
 * to the order's intent; for an order placed before intents existed, to its custom_id (the
 * userId set at creation), falling back to fallbackUserId (the session, on the return path).
 */
export async function creditCapture(
  orderId: string,
  capture: Capture,
  fallbackUserId?: string | null
): Promise<CreditOutcome> {
  const { captureId, status, amountUsd: gross } = capture;
  // From here on PayPal has (or may have) taken the buyer's money, so every exit
  // that does not credit them is a real discrepancy. These used to be bare
  // `return "failed"`s: no ledger row, no log, nothing to reconcile against.
  if (!(gross > 0)) {
    console.error("[topup] captured payment has a non-positive amount", { orderId, captureId, amountUsd: gross });
    return "failed";
  }
  // Before an intent is made up from the bare number: 500 yen are not 500 dollars.
  if (capture.currency !== "USD") {
    logPayment("ERROR", "payment_mismatch", {
      reason: "currency",
      rail: "PAYPAL",
      providerRef: orderId,
      captureId,
      captureStatus: status,
      paid: gross,
      currency: capture.currency,
    });
    return "failed";
  }

  try {
    // Before looking at the status: the reconciler goes by intents, so without one nobody
    // would come back for a payment that has yet to clear.
    const intent = await paypalIntent(orderId, capture.customId || fallbackUserId, gross);
    if (!intent) {
      console.error("[topup] captured payment cannot be attributed to a user", {
        orderId,
        captureId,
        amountUsd: gross,
      });
      return "failed";
    }
    const mismatch = (reason: string): CreditOutcome => {
      logPayment("ERROR", "payment_mismatch", {
        reason,
        rail: "PAYPAL",
        intentId: intent.id,
        providerRef: orderId,
        captureId,
        captureStatus: status,
        expectedUsd: Number(intent.amountUsd),
        paidUsd: gross,
      });
      return "failed";
    };

    switch (status) {
      case "COMPLETED":
        break;
      case "PENDING":
        await reopenIntent(intent.id);
        return "pending";
      case "DECLINED":
      case "FAILED":
      case "REFUNDED":
        await closeIntent(intent.id, "FAILED");
        return "unpaid";
      default: // PARTIALLY_REFUNDED before we credited it, or something new
        return mismatch(`capture_${status.toLowerCase()}`);
    }

    if (!new Prisma.Decimal(gross).equals(intent.amountUsd)) return mismatch("amount");
    if (capture.customId && capture.customId !== intent.userId) return mismatch("user");
    // The intent alone does not tell: during a rollback the previous revision captures and
    // credits orders without knowing about intents, and crediting this one would pay twice.
    if (await inLedger(orderId)) {
      await settleCredited(intent.id);
      return "already";
    }
    const balance = await applyTopUp(intent.id, { providerRef: orderId, note: `PayPal ${captureId}` });
    return balance === null ? "already" : "credited";
  } catch (err) {
    console.error("[topup] payment taken but not recorded", {
      orderId,
      captureId,
      status,
      grossUsd: gross,
      err: errorText(err),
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
