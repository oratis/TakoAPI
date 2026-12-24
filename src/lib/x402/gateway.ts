import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { SettleResponse } from "@x402/core/types";
import type { NextRequest } from "next/server";
import type { X402Status } from "@prisma/client";
import { recordX402Call, type MeterInput } from "@/lib/billing";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/ratelimit";
import { x402ConfigFor, type PaymentOffer, type X402Config } from "./config";
import { REFUSED_BY_FACILITATOR, SETTLE_TIMEOUT_MS, settlePayment, VERIFY_TIMEOUT_MS, verifyPayment } from "./facilitator";
import { checkPayment, type AcceptedPayment } from "./payload";

// Paying for one gateway call with x402: verify, claim, call the agent, settle.
// See docs/09-web3-crypto-payments.md §5.2.
//
// The claim sits before the agent call for a reason. A signature stays valid until it is
// settled, so without it the same payment sent ten times at once is verified ten times, runs
// the agent ten times, and settles once.
//
// The routes own their response format; this module hands them the status, words and headers.

/** What a route needs to know about x402 for this request. */
export type X402Request = {
  config: X402Config;
  /** The PAYMENT-SIGNATURE header, when the caller is paying for this call. */
  signature: string | null;
};

/** Null when x402 is off, or not allowed for this caller: the route then behaves as it always did. */
export function x402Request(headers: Headers): X402Request | null {
  const config = x402ConfigFor(headers);
  return config && { config, signature: headers.get("payment-signature") };
}

/**
 * A keyless caller has nothing else to be limited by. Runs before any lookup or verification.
 * The IP is whatever the caller claims, so these buckets need a prefix of their own: sharing
 * one with the payers' would let anybody use up a payer's allowance by claiming its address.
 */
export function x402IpLimit(req: NextRequest) {
  return checkRateLimit(req, { key: "x402-ip", windowMs: 60_000, max: 60 });
}

const PAYER_LIMIT_PER_MINUTE = 60;

/**
 * Verifications a minute for everybody together. Each is a request to the facilitator on our
 * account, made for a caller who has proven nothing: the IP limit above holds back only those
 * who are honest about their address. Beyond this we would run into the facilitator's own
 * limit, which settlements and crypto top-ups share.
 */
const VERIFY_LIMIT_PER_MINUTE = 600;

/**
 * How many calls one address may have open, counting those it recently did not pay for. Each
 * authorization is verified on its own, against the same balance: without this, a wallet with
 * the price of one call gets sixty agent runs out of it and pays for one.
 */
const MAX_UNPAID_CALLS = 5;
const UNPAID_WINDOW_MS = 60 * 60_000;
/** As in billing.ts: with two connections per instance a burst has to be allowed to queue. */
const CLAIM_TX = { maxWait: 10_000, timeout: 15_000 } as const;

export type Refusal = {
  status: 400 | 402 | 409 | 429 | 503;
  error: string;
  detail: string;
  headers: Record<string, string>;
};

type LogFields = Record<string, unknown>;
function log(severity: "INFO" | "WARNING" | "ERROR", event: string, fields: LogFields) {
  console.log(JSON.stringify({ severity, event, message: event, ...fields }));
}

/** Headers of a 402 that invites payment. Never cacheable: the offer is for now and for this caller. */
export function paymentRequiredHeaders(
  offer: PaymentOffer,
  error = "PAYMENT-SIGNATURE header is required"
): Record<string, string> {
  return {
    "PAYMENT-REQUIRED": encodePaymentRequiredHeader({
      x402Version: 2,
      error,
      resource: offer.resource,
      accepts: [offer.requirements],
      extensions: offer.extensions,
    }),
    "Cache-Control": "no-store",
  };
}

/** The answer to a call that came with neither a key nor a payment. */
export function paymentRequired(offer: PaymentOffer): Refusal {
  return {
    status: 402,
    error: "Payment required",
    detail: `This agent costs $${offer.priceUsd} per call. Pay in USDC with x402 (see the PAYMENT-REQUIRED header), or send an API key with credit.`,
    headers: paymentRequiredHeaders(offer),
  };
}

/**
 * The answer to someone who wants to pay for a stream. It carries no PAYMENT-REQUIRED
 * header: a client would sign that and come straight back, for the same answer.
 */
export function streamingNotPayable(slug: string): Refusal {
  return {
    status: 402,
    error: "Payment required",
    detail: `Streaming cannot be paid per call. Use POST /v1/agents/${slug}/message to pay with x402, or send an API key with credit.`,
    headers: { "Cache-Control": "no-store" },
  };
}

// The first two must not suggest a new payment: this one may still go through.
const PAYMENT_USED: Record<X402Status, string> = {
  CLAIMED: "This payment is already paying for a call that is still running. Do not pay for that call again.",
  PENDING: "This payment was already used for a call and is being confirmed. Do not pay for that call again.",
  SETTLED: "This payment was already used for a call. It was charged once. A new call needs a new payment.",
  VOID: "This payment was already used for a call that failed. Nothing was charged. A new call needs a new payment.",
  FAILED: "This payment was already used for a call and could not be settled. A new call needs a new payment.",
};

function alreadyUsed(status: X402Status): Refusal {
  return {
    status: 409,
    error: "Payment already used",
    detail: PAYMENT_USED[status],
    headers: { "Cache-Control": "no-store" },
  };
}

const unavailable = (detail: string): Refusal => ({
  status: 503,
  error: "Payment unavailable",
  detail,
  headers: { "Retry-After": "5", "Cache-Control": "no-store" },
});

/** The replay guard's key, in the one spelling it is stored under. */
function claimKey(offer: PaymentOffer, payment: AcceptedPayment) {
  return {
    network: offer.requirements.network,
    asset: offer.requirements.asset.toLowerCase(),
    payer: payment.payer,
    nonce: payment.nonce,
  };
}

/** A payment that is verified and claimed. Hand it to `finishPayment` once the agent has answered. */
export type ClaimedPayment = { id: string; offer: PaymentOffer; accepted: AcceptedPayment };

export type TakePaymentResult = { ok: true; payment: ClaimedPayment } | { ok: false; refusal: Refusal };

/**
 * Check, verify and claim a payment. Do this last before calling the agent: from here on
 * the payment is spoken for, and a request refused later would have used it up for nothing.
 */
export async function takePayment(
  req: NextRequest,
  offer: PaymentOffer,
  signature: string,
  caller: { userId: string | null; upstreamTimeoutMs: number }
): Promise<TakePaymentResult> {
  const refuse = (refusal: Refusal, reason: string, extra: LogFields = {}): TakePaymentResult => {
    log("WARNING", "x402_payment_refused", { status: refusal.status, reason, agentSlug: offer.agentSlug, ...extra });
    return { ok: false, refusal };
  };
  const invalid = (reason: string, extra?: LogFields) =>
    refuse(
      {
        status: 402,
        error: "Payment not accepted",
        detail: `The payment was refused: ${reason}. Nothing was charged.`,
        headers: paymentRequiredHeaders(offer, reason),
      },
      reason,
      extra
    );

  let decoded: unknown;
  try {
    decoded = decodePaymentSignatureHeader(signature);
  } catch {
    decoded = null;
  }
  // Everything still to happen before the payment lands, each step as slow as it may be.
  const minValiditySeconds = Math.ceil(
    (VERIFY_TIMEOUT_MS + caller.upstreamTimeoutMs + SETTLE_TIMEOUT_MS) / 1000
  );
  const check = checkPayment(decoded, offer, minValiditySeconds);
  if (!check.ok) {
    if (!check.malformed) return invalid(check.reason);
    return refuse(
      {
        status: 400,
        error: "Invalid payment",
        detail: `PAYMENT-SIGNATURE is not an x402 v2 'exact' payment with an EIP-3009 authorization (${check.reason}). Nothing was charged.`,
        headers: { "Cache-Control": "no-store" },
      },
      check.reason
    );
  }

  const accepted = check.payment;
  const key = claimKey(offer, accepted);
  const { payer } = accepted;
  const slowDown = (detail: string, retryAfterMs: number, reason: string) =>
    refuse(
      {
        status: 429,
        error: "Too many requests",
        detail: `${detail} Nothing was charged; the same payment can be sent again.`,
        headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) },
      },
      reason,
      { payer }
    );
  const findClaim = () =>
    prisma.x402Payment.findUnique({ where: { network_asset_payer_nonce: key }, select: { status: true } });
  try {
    // Ahead of the verification, which would call a spent authorization invalid. That is a
    // 402, and to a client whose first answer got lost on the way a 402 says "pay again".
    const used = await findClaim();
    if (used) return refuse(alreadyUsed(used.status), "already_used", { payer });

    const room = await checkRateLimit(req, {
      key: "x402-verify",
      windowMs: 60_000,
      max: VERIFY_LIMIT_PER_MINUTE,
      perIp: false,
    });
    if (!room.ok) {
      log("ERROR", "x402_verify_unavailable", { detail: "verify_limit", agentSlug: offer.agentSlug });
      return slowDown("Too many payments are being checked.", room.retryAfterMs, "verify_limit");
    }

    const verified = await verifyPayment(offer.config, accepted.facilitatorPayload, offer.requirements, payer);
    if (!verified.ok && verified.kind === "invalid") {
      // Or it was spent while we asked, by the same payment sent twice.
      const meanwhile = await findClaim();
      if (meanwhile) return refuse(alreadyUsed(meanwhile.status), "already_used", { payer });
      return invalid(verified.reason, { payer });
    }
    if (!verified.ok) {
      log("ERROR", "x402_verify_unavailable", { detail: verified.detail, agentSlug: offer.agentSlug });
      return refuse(
        unavailable("Your payment could not be checked. Nothing was charged; try again with the same payment."),
        "verify_unavailable",
        { payer }
      );
    }

    // Only a verified address is an identity; before that it is whatever the caller typed.
    const limit = await checkRateLimit(req, {
      key: `x402-payer:${payer}`,
      windowMs: 60_000,
      max: PAYER_LIMIT_PER_MINUTE,
      perIp: false,
    });
    if (!limit.ok) return slowDown("Too many calls paid from this address.", limit.retryAfterMs, "rate_limited");

    const row = await prisma.$transaction(async (tx) => {
      // One at a time per payer, or a burst would count before any of it is written.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`x402:${payer}`}, 0))`;
      const unpaid = await tx.x402Payment.count({
        where: {
          network: key.network,
          asset: key.asset,
          payer,
          OR: [
            { status: "CLAIMED" },
            {
              status: "FAILED",
              createdAt: { gt: new Date(Date.now() - UNPAID_WINDOW_MS) },
              // Those failed because of our account, which is not the buyer's doing.
              NOT: { errorReason: { startsWith: REFUSED_BY_FACILITATOR } },
            },
          ],
        },
      });
      if (unpaid >= MAX_UNPAID_CALLS) return null;
      return tx.x402Payment.create({
        data: {
          ...key,
          payTo: offer.requirements.payTo.toLowerCase(),
          amountUsd: offer.priceUsd,
          agentId: offer.agentId,
          userId: caller.userId,
          validBefore: accepted.validBefore,
        },
        select: { id: true },
      });
    }, CLAIM_TX);
    if (!row) return slowDown("Too many calls from this address are running or were not paid for.", 30_000, "unpaid_calls");
    return { ok: true, payment: { id: row.id, offer, accepted } };
  } catch (err) {
    if ((err as { code?: unknown })?.code === "P2002") return refuse(alreadyUsed("CLAIMED"), "already_used", { payer });
    log("ERROR", "x402_claim_failed", { payer, err: err instanceof Error ? err.message : String(err) });
    return refuse(
      unavailable("Your payment could not be recorded. Nothing was charged; try again."),
      "claim_failed",
      { payer }
    );
  }
}

export type FinishPaymentResult =
  /** Return the agent's answer, with these headers. */
  | { ok: true; headers: Record<string, string> }
  /** Do not return the agent's answer: it was not paid for. */
  | { ok: false; refusal: Refusal };

/**
 * Settle a claimed payment if the call may be charged, and record both. Await it before
 * responding, for the reason given at `debitInvocation`.
 */
export async function finishPayment(
  payment: ClaimedPayment,
  call: Omit<MeterInput, "billedUsd" | "holdId" | "units">,
  billable: boolean
): Promise<FinishPaymentResult> {
  const { offer, accepted, id: paymentId } = payment;
  const { requirements } = offer;
  if (!billable) {
    // The authorization is simply never used, and expires.
    await recordX402Call(call, { paymentId, status: "VOID" });
    return { ok: true, headers: {} };
  }

  const outcome = await settlePayment(offer.config, accepted.facilitatorPayload, requirements);
  const { txHash } = outcome;
  const response = (settlement: Pick<SettleResponse, "success" | "errorReason">) => ({
    "PAYMENT-RESPONSE": encodePaymentResponseHeader({
      ...settlement,
      transaction: txHash ?? "",
      network: requirements.network,
      payer: accepted.payer,
    }),
  });
  const fields = { paymentId, payer: accepted.payer, txHash, agentSlug: offer.agentSlug, amountUsd: Number(offer.priceUsd) };

  if (outcome.status === "FAILED") {
    // Refused because of us and not the buyer, every call fails like this until it is fixed.
    log(outcome.reason.startsWith(REFUSED_BY_FACILITATOR) ? "ERROR" : "WARNING", "x402_settle_failed", { ...fields, reason: outcome.reason });
    await recordX402Call(
      { ...call, status: 402, errorCode: "PAYMENT_NOT_SETTLED" },
      { paymentId, status: "FAILED", txHash, errorReason: outcome.reason }
    );
    return {
      ok: false,
      refusal: {
        status: 402,
        error: "Payment failed",
        detail: `The agent answered, but the payment could not be settled: ${outcome.reason}. Nothing was charged.`,
        headers: {
          ...paymentRequiredHeaders(offer, outcome.reason),
          ...response({ success: false, errorReason: outcome.reason }),
        },
      },
    };
  }

  const billedUsd = Number(offer.priceUsd);
  if (outcome.status === "PENDING") {
    log("WARNING", "x402_settle_pending", { ...fields, reason: outcome.reason });
    await recordX402Call({ ...call, billedUsd }, { paymentId, status: "PENDING", txHash, errorReason: outcome.reason });
    // The protocol's answer for "sent, not confirmed" names a transaction. Without one there
    // is no conforming PAYMENT-RESPONSE to send, and a bare failure would read as "not paid".
    return { ok: true, headers: txHash ? response({ success: false, errorReason: "settlement_pending" }) : {} };
  }

  log("INFO", "x402_settled", fields);
  await recordX402Call({ ...call, billedUsd }, { paymentId, status: "SETTLED", txHash });
  return { ok: true, headers: response({ success: true }) };
}
