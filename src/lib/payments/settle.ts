import { Prisma, type PaymentIntent } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { applyTopUp } from "@/lib/billing";
import { getCheckout, settlementNetwork, type Checkout } from "@/lib/payments/coinbase";
import { closeIntent } from "@/lib/payments/intents";
import { logPayment } from "@/lib/payments/log";
import { syncRefund } from "@/lib/payments/refund";

export type TopUpState =
  | "credited" // by this call
  | "already" // by an earlier one
  | "pending" // not paid, or not confirmed on-chain yet
  | "failed"
  | "expired"
  | "mismatch"; // paid, but it does not fit the intent: not credited, a human has to look

/**
 * What to do about a webhook: it names a checkout, and that is all we take from it. The
 * state comes from Coinbase. Returns null when the checkout is none of ours, since the
 * same Coinbase account may well be used for other things.
 */
export async function syncCheckout(checkoutId: string): Promise<TopUpState | null> {
  const checkout = await getCheckout(checkoutId);
  const intentId = checkout.metadata?.intentId;
  const intent =
    (await prisma.paymentIntent.findUnique({
      where: { rail_providerRef: { rail: "COINBASE_CHECKOUT", providerRef: checkout.id } },
    })) ??
    // Normally unnecessary. It covers a checkout whose id we failed to store.
    (intentId
      ? await prisma.paymentIntent.findFirst({ where: { id: intentId, rail: "COINBASE_CHECKOUT" } })
      : null);
  if (!intent) {
    if (intentId && checkout.status === "COMPLETED") {
      logPayment("ERROR", "payment_mismatch", {
        reason: "unknown_intent",
        providerRef: checkout.id,
        intentId,
        paid: checkout.amount,
      });
    }
    return null;
  }
  return settle(intent, checkout);
}

/** The same for a caller that starts from our side: the return page and the reconciler. */
export async function syncIntent(intent: PaymentIntent): Promise<TopUpState> {
  if (!intent.providerRef) return "pending";
  return settle(intent, await getCheckout(intent.providerRef));
}

/**
 * The one place a crypto top-up is credited or closed. Only COMPLETED counts as paid: the
 * docs are explicit that a redirect, a webhook alone, or an ACTIVE checkout does not.
 * https://docs.cdp.coinbase.com/api-reference/business-api/rest-api/checkouts/introduction
 */
async function settle(intent: PaymentIntent, checkout: Checkout): Promise<TopUpState> {
  const ours = !intent.providerRef || intent.providerRef === checkout.id;

  if (ours && (intent.status === "SETTLED" || intent.status === "REFUNDED")) {
    await syncRefund(intent, checkout);
    return "already";
  }

  switch (checkout.status) {
    case "COMPLETED": {
      const wrong = mismatches(intent, checkout);
      if (wrong.length > 0) return reportMismatch(intent, checkout, wrong.join("+"));
      const balance = await applyTopUp(intent.id, {
        providerRef: checkout.id,
        note: `USDC via Coinbase ${checkout.id}`,
        asset: checkout.settlement?.currency ?? checkout.currency,
        network: settlementNetwork(),
        txHash: checkout.transactionHash,
      });
      return balance === null ? "already" : "credited";
    }
    case "REFUNDED":
    case "PARTIALLY_REFUNDED":
      // Paid, and sent back from outside this app, before we ever credited it.
      return reportMismatch(intent, checkout, "refunded_before_credit");
    case "FAILED":
      if (ours) await closeIntent(intent.id, "FAILED");
      return "failed";
    case "EXPIRED":
    case "DEACTIVATED":
      if (ours) await closeIntent(intent.id, "EXPIRED");
      return "expired";
    default:
      return "pending";
  }
}

/** Everything about a paid checkout that has to agree with what we asked for. */
function mismatches(intent: PaymentIntent, checkout: Checkout): string[] {
  const { settlement } = checkout;
  const wrong: string[] = [];
  if (intent.providerRef && intent.providerRef !== checkout.id) wrong.push("checkout");
  if (checkout.metadata?.intentId !== intent.id) wrong.push("metadata");
  if (checkout.currency !== "USDC" || (settlement && settlement.currency !== "USDC")) wrong.push("currency");
  // `amount` is what we asked for and `settlement.totalAmount` what the buyer was charged.
  if (
    !sameAmount(checkout.amount, intent.amountUsd) ||
    (settlement && !sameAmount(settlement.totalAmount, intent.amountUsd))
  ) {
    wrong.push("amount");
  }
  return wrong;
}

function sameAmount(reported: string, expected: Prisma.Decimal): boolean {
  return /^\d+(\.\d+)?$/.test(reported) && expected.equals(reported);
}

function reportMismatch(intent: PaymentIntent, checkout: Checkout, reason: string): TopUpState {
  logPayment("ERROR", "payment_mismatch", {
    reason,
    rail: intent.rail,
    intentId: intent.id,
    userId: intent.userId,
    providerRef: checkout.id,
    expectedUsd: Number(intent.amountUsd),
    checkoutStatus: checkout.status,
    paid: checkout.amount,
    charged: checkout.settlement?.totalAmount ?? null,
    currency: checkout.currency,
    metadataIntentId: checkout.metadata?.intentId ?? null,
  });
  return "mismatch";
}
