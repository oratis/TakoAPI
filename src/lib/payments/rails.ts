import { cryptoAllowedFrom } from "@/lib/cryptoAvailability";
import { createOrder, paypalConfigured } from "@/lib/paypal";
import { coinbaseConfigured, coinbaseIsLive, createCheckout } from "@/lib/payments/coinbase";
import { closeIntent, markPending, openIntent } from "@/lib/payments/intents";
import { errorText, logPayment } from "@/lib/payments/log";
import { returnUrl } from "@/lib/payments/return";
import { topUpFeeUsd } from "@/lib/topup";

// The ways to pay for a top-up. A rail only has to say whether it is on offer and to turn
// an intent into something the buyer can pay; how the money is credited does not depend on
// it (`applyTopUp`).

export const RAILS = ["paypal", "coinbase_checkout"] as const;
export type RailName = (typeof RAILS)[number];

type NewOrder = {
  intentId: string;
  userId: string;
  amountUsd: string;
  /** Language of the page the buyer pays from, and is to be returned to. */
  locale?: string;
};

type Rail = {
  dbName: "PAYPAL" | "COINBASE_CHECKOUT";
  /** Whether this caller may start a payment now. Never asked about one already started. */
  available(headers: Headers): boolean;
  createOrder(order: NewOrder): Promise<{ providerRef: string; payUrl: string }>;
};

/** Long enough to connect a wallet and pay; the default of a day would leave dead ones around. */
const CHECKOUT_TTL_MS = 60 * 60_000;

/**
 * Stops new crypto payments while leaving the credentials in place. Removing those stops
 * them too, but then nobody can find out what became of the payments already under way.
 */
function cryptoTopUpPaused(): boolean {
  return !["", "0", "false"].includes(process.env.TAKO_CRYPTO_TOPUP_PAUSED?.trim().toLowerCase() ?? "");
}

const rails: Record<RailName, Rail> = {
  paypal: {
    dbName: "PAYPAL",
    available: () => paypalConfigured(),
    async createOrder({ userId, amountUsd, locale }) {
      const order = await createOrder({
        amountUsd: Number(amountUsd),
        returnUrl: returnUrl("return", {}, locale),
        cancelUrl: returnUrl("return", { cancel: "1" }, locale),
        reference: userId,
      });
      return { providerRef: order.id, payUrl: order.approveUrl };
    },
  },
  coinbase_checkout: {
    dbName: "COINBASE_CHECKOUT",
    available: (headers) => coinbaseConfigured() && !cryptoTopUpPaused() && cryptoAllowedFrom(headers),
    async createOrder({ intentId, amountUsd, locale }) {
      if (!coinbaseIsLive() && process.env.NODE_ENV === "production") {
        logPayment("ERROR", "payment_sandbox_in_production", { intentId });
      }
      const checkout = await createCheckout({
        intentId,
        amountUsd,
        expiresAt: new Date(Date.now() + CHECKOUT_TTL_MS),
        returnUrl: returnUrl("coinbase/return", { intent: intentId }, locale),
        failUrl: returnUrl("coinbase/return", { intent: intentId, failed: "1" }, locale),
      });
      return { providerRef: checkout.id, payUrl: checkout.url };
    },
  },
};

/** What to offer this caller. Used for display and again when a payment is created. */
export function availableRails(headers: Headers): RailName[] {
  return RAILS.filter((name) => rails[name].available(headers));
}

export type StartedTopUp =
  | { ok: true; intentId: string; providerRef: string; payUrl: string }
  | { ok: false; reason: "balance_limit" | "provider_error" };

/** Open an intent and get the buyer a page to pay it on. The caller has checked the rail. */
export async function startTopUp(
  name: RailName,
  userId: string,
  grossUsd: number,
  locale?: string
): Promise<StartedTopUp> {
  const rail = rails[name];
  // Providers take cents, so the intent has to be in cents too, or it could never match.
  const amountUsd = grossUsd.toFixed(2);
  const intentId = await openIntent({
    userId,
    rail: rail.dbName,
    amountUsd,
    feeUsd: topUpFeeUsd(Number(amountUsd)),
  });
  if (!intentId) return { ok: false, reason: "balance_limit" };

  let order;
  try {
    order = await rail.createOrder({ intentId, userId, amountUsd, locale });
  } catch (err) {
    // The buyer never gets a link, so nobody can pay an order that may exist after all.
    await closeIntent(intentId, "FAILED");
    logPayment("ERROR", "payment_provider_error", { rail: rail.dbName, intentId, err: errorText(err) });
    return { ok: false, reason: "provider_error" };
  }
  await markPending(intentId, order.providerRef);
  return { ok: true, intentId, ...order };
}
