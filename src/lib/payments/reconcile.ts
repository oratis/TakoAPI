import type { PaymentIntent } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOrder, paypalConfigured } from "@/lib/paypal";
import { creditCapture } from "@/lib/topup";
import { CoinbaseError, coinbaseConfigured, getCheckout } from "@/lib/payments/coinbase";
import { closeIntent, OPEN_STATUSES } from "@/lib/payments/intents";
import { errorText, logPayment } from "@/lib/payments/log";
import { syncRefund } from "@/lib/payments/refund";
import { syncIntent } from "@/lib/payments/settle";

// Asks the providers about every payment and refund that is still open, so that a webhook
// which never came costs the buyer some minutes and not their money. Deliberately knows
// nothing about whether new payments are on offer (rails.ts): switching those off must not
// strand the ones already under way.

const MINUTE = 60_000;
/** Leave the webhook and the return page time to do it first. */
const MIN_AGE_MS = 2 * MINUTE;
/** An order we have no provider reference for was never shown to a buyer. */
const UNSENT_TTL_MS = 15 * MINUTE;
/** "The API caller has 6 hours … to redirect your payer" (PayPal Orders v2, `links`). */
const PAYPAL_ORDER_TTL_MS = 6 * 60 * MINUTE;
/** Well past the point where an order nobody paid has been closed, if we run at all. */
const PAYPAL_UNPAID_GONE_MS = 2 * PAYPAL_ORDER_TTL_MS;
/** A bank payment through PayPal can take a week or more to clear. */
const PAYPAL_CLEARING_OVERDUE_MS = 14 * 24 * 60 * MINUTE;
/** Checkouts expire after an hour (rails.ts); one still open now is stuck. */
const CHECKOUT_OVERDUE_MS = 90 * MINUTE;
const REFUND_OVERDUE_MS = 10 * MINUTE;
const GONE_AFTER_MS = 48 * 60 * MINUTE;

const BATCH = 200;

type Tally = Record<string, number>;

export async function reconcilePayments(budgetMs = 90_000) {
  const deadline = Date.now() + budgetMs;
  const topUps: Tally = {};
  const refunds: Tally = {};
  const count = (tally: Tally, key: string) => (tally[key] = (tally[key] ?? 0) + 1);

  // Least recently looked at first, so that a few stuck ones cannot use up every batch.
  const open = await prisma.paymentIntent.findMany({
    where: { status: { in: [...OPEN_STATUSES] }, createdAt: { lt: new Date(Date.now() - MIN_AGE_MS) } },
    orderBy: { updatedAt: "asc" },
    take: BATCH,
  });
  for (const intent of open) {
    if (Date.now() > deadline) {
      count(topUps, "not_reached");
      continue;
    }
    try {
      count(topUps, await reconcileTopUp(intent));
    } catch (err) {
      count(topUps, "error");
      logPayment("ERROR", "payment_provider_error", { ...about(intent), err: errorText(err) });
    }
    await touch(intent.id).catch(() => {});
  }

  const refunding = await prisma.paymentIntent.findMany({
    where: { rail: "COINBASE_CHECKOUT", refundStatus: { in: ["REQUESTED", "PENDING"] } },
    orderBy: { updatedAt: "asc" },
    take: BATCH,
  });
  for (const intent of refunding) {
    if (Date.now() > deadline) {
      count(refunds, "not_reached");
      continue;
    }
    try {
      count(refunds, await reconcileRefund(intent));
    } catch (err) {
      count(refunds, "error");
      logPayment("ERROR", "payment_provider_error", { ...about(intent), err: errorText(err) });
    }
    await touch(intent.id).catch(() => {});
  }

  const summary = { topUps, refunds };
  logPayment("INFO", "payment_reconcile_run", summary);
  return summary;
}

async function reconcileTopUp(intent: PaymentIntent): Promise<string> {
  const age = Date.now() - intent.createdAt.getTime();
  if (!intent.providerRef) {
    if (age < UNSENT_TTL_MS) return "pending";
    await closeIntent(intent.id, "EXPIRED");
    return "expired";
  }
  return intent.rail === "PAYPAL"
    ? reconcilePaypal(intent, intent.providerRef, age)
    : reconcileCheckout(intent, age);
}

async function reconcileCheckout(intent: PaymentIntent, age: number): Promise<string> {
  if (!coinbaseConfigured()) return unreachable(intent);
  let state: string;
  try {
    state = await syncIntent(intent);
  } catch (err) {
    // Not a glitch after two days: the sandbox purges old checkouts, and a changed endpoint
    // or account does not know them. Closing is safe, since a late payment still settles.
    if (err instanceof CoinbaseError && err.status === 404 && age > GONE_AFTER_MS) {
      await closeIntent(intent.id, "EXPIRED");
      return "expired";
    }
    throw err;
  }
  if (state === "pending" && age > CHECKOUT_OVERDUE_MS) {
    logPayment("ERROR", "payment_unresolved", { ...about(intent), ageMinutes: Math.round(age / MINUTE) });
  }
  return state;
}

async function reconcilePaypal(intent: PaymentIntent, orderId: string, age: number): Promise<string> {
  if (!paypalConfigured()) return unreachable(intent);
  const order = await getOrder(orderId);
  if (order.capture) {
    const outcome = await creditCapture(orderId, order.capture, intent.userId);
    // Never given up on: the money may still arrive, and nobody would look again.
    if (outcome === "pending" && age > PAYPAL_CLEARING_OVERDUE_MS) {
      logPayment("ERROR", "payment_unresolved", { ...about(intent), ageMinutes: Math.round(age / MINUTE) });
    }
    return outcome;
  }
  if (order.status === null && age > PAYPAL_UNPAID_GONE_MS) {
    // Still open at this age means that a capture was under way when we last looked. PayPal
    // not knowing the order now points at changed credentials. Said once, since it is closed
    // below; a payment that arrives after all still settles.
    logPayment("ERROR", "payment_unresolved", {
      reason: "order_gone",
      ...about(intent),
      userId: intent.userId,
      ageMinutes: Math.round(age / MINUTE),
    });
  }
  // An order that is approved but was never captured is left to lapse: the buyer has not been
  // charged, may have paid some other way since, and does not expect a charge from a
  // background job.
  if (order.status === null || order.status === "VOIDED" || age > PAYPAL_ORDER_TTL_MS) {
    await closeIntent(intent.id, "EXPIRED");
    return "expired";
  }
  return "pending";
}

async function reconcileRefund(intent: PaymentIntent): Promise<string> {
  if (!coinbaseConfigured() || !intent.providerRef) return unreachable(intent);
  const seen = await syncRefund(intent, await getCheckout(intent.providerRef));
  const age = Date.now() - (intent.refundRequestedAt?.getTime() ?? 0);
  if ((seen === "absent" || seen === "unclear") && age > REFUND_OVERDUE_MS) {
    // Only reported. Repeating the request is for an admin to decide (POST /api/billing/refund).
    logPayment("ERROR", "refund_unknown", { ...about(intent), refundedUsd: Number(intent.refundedUsd) });
  }
  return seen.toLowerCase();
}

/** The provider's credentials are gone while money may still be under way. */
function unreachable(intent: PaymentIntent): string {
  logPayment("ERROR", "payment_unresolved", { reason: "no_credentials", ...about(intent) });
  return "unreachable";
}

const about = (intent: PaymentIntent) => ({
  rail: intent.rail,
  intentId: intent.id,
  providerRef: intent.providerRef,
});

async function touch(id: string): Promise<void> {
  await prisma.paymentIntent.updateMany({ where: { id }, data: { updatedAt: new Date() } });
}
