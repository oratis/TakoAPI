import type { PaymentMode, Prisma, PricingModel } from "@prisma/client";
import { cryptoAllowedFrom } from "@/lib/cryptoAvailability";
import { x402Enabled } from "./config";

// Agents that charge their callers themselves (`Agent.paymentMode = UPSTREAM_X402`): the
// gateway carries the payment between the two and has no part in it. We charge nothing,
// record no payment, and do not look inside what is relayed.
// See docs/09-web3-crypto-payments.md §5.3.

type PaymentTerms = {
  paymentMode: PaymentMode;
  pricingModel: PricingModel;
  unitPriceUsd: Prisma.Decimal | null;
};

/**
 * The agent as far as our own charging is concerned: free, if it charges for itself. Every
 * route applies this to the row it loads, so that no later step can bill for such an agent,
 * reserve credit for it, or offer to be paid for it, whatever price the row still carries.
 */
export function asCharged<T extends PaymentTerms>(agent: T): T {
  return agent.paymentMode === "UPSTREAM_X402" ? { ...agent, pricingModel: "FREE", unitPriceUsd: null } : agent;
}

/**
 * Who charges for an agent, going by its card. A price set here wins: the card is the agent's
 * own file, and editing it must not switch off what the platform charges.
 */
export function paymentModeFor(card: { chargesX402: boolean }, pricingModel: PricingModel): PaymentMode {
  return card.chargesX402 && pricingModel === "FREE" ? "UPSTREAM_X402" : "PLATFORM";
}

// Named one by one: the request also carries the caller's TakoAPI key, and whatever else it
// carries is none of the agent's business. The X- names are x402 v1, which the published
// a2a-x402 extension still builds on, and the older spelling of the A2A extensions header.
const REQUEST_HEADERS = ["payment-signature", "x-payment", "a2a-extensions", "x-a2a-extensions"];
const RESPONSE_HEADERS = [
  "payment-required",
  "payment-response",
  "x-payment-response",
  "a2a-extensions",
  "x-a2a-extensions",
];

function pick(headers: Headers, names: string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = headers.get(name);
    if (value !== null) picked[name] = value;
  }
  return picked;
}

const METADATA_PREFIX = "x402.payment.";

/** The message without a payment in its metadata, where the A2A transport carries it. */
function withoutPayment(message: Record<string, unknown>): Record<string, unknown> {
  const { metadata } = message;
  if (typeof metadata !== "object" || metadata === null) return message;
  const kept = Object.entries(metadata).filter(([key]) => !key.startsWith(METADATA_PREFIX));
  return { ...message, metadata: Object.fromEntries(kept) };
}

export type PaymentRelay = {
  /** Whether payments are relayed for this caller and agent at all. */
  open: boolean;
  /** Headers to add to the request to the agent. */
  request: Record<string, string>;
  /** Headers of the agent's answer to hand to the caller. */
  response: (upstream: Response) => Record<string, string>;
  /** The message as it may be sent to the agent. */
  message: (message: Record<string, unknown>) => Record<string, unknown>;
};

/**
 * What to answer when the agent itself answered 402. x402 v1 puts the terms in the body, so
 * that goes back as it is; v2 has them in a header and lets the body be anything, or nothing.
 */
export function paymentTerms(body: unknown): object {
  if (typeof body === "object" && body !== null) return body;
  return { error: "Payment required", detail: "This agent charges its callers itself. Its terms are in the PAYMENT-REQUIRED header." };
}

/** Whether an A2A result is the agent asking for payment, the way the a2a-x402 extension does. */
export function asksForPayment(result: Record<string, unknown> | undefined): boolean {
  const status = result?.status as { message?: { metadata?: Record<string, unknown> } } | undefined;
  return status?.message?.metadata?.[`${METADATA_PREFIX}status`] === "payment-required";
}

const CLOSED: PaymentRelay = { open: false, request: {}, response: () => ({}), message: (m) => m };

/**
 * What to carry between this caller and this agent. Nothing, and nothing altered, unless
 * the agent charges for itself and x402 is on. Where crypto payments are not allowed the
 * caller's payment is held back in both places it can travel in.
 */
export function paymentRelay(agent: Pick<PaymentTerms, "paymentMode">, caller: Headers): PaymentRelay {
  if (agent.paymentMode !== "UPSTREAM_X402" || !x402Enabled()) return CLOSED;
  if (!cryptoAllowedFrom(caller)) return { ...CLOSED, message: withoutPayment };
  return {
    open: true,
    request: pick(caller, REQUEST_HEADERS),
    response: (upstream) => pick(upstream.headers, RESPONSE_HEADERS),
    message: (m) => m,
  };
}
