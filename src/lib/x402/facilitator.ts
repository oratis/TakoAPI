import { HTTPFacilitatorClient } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { cdpJwt } from "@/lib/cdpJwt";
import type { X402Config } from "./config";

// Talks to the facilitator, the service that checks a payment and submits it to the chain.
// Its answers are reduced here to what the gateway has to decide. The one that matters: did a
// settlement definitely fail, or is it merely unknown? A buyer may only be asked to pay again
// in the first case.

export const VERIFY_TIMEOUT_MS = 10_000;
export const SETTLE_TIMEOUT_MS = 25_000;

function client({ url, cdp }: X402Config["facilitator"], timeoutMs: number) {
  const { host, pathname } = new URL(url);
  return new HTTPFacilitatorClient({
    url,
    timeoutMs,
    ...(cdp && {
      createAuthHeaders: async () => {
        const auth = (method: "GET" | "POST", path: string) => ({
          Authorization: `Bearer ${cdpJwt(cdp, { uris: [`${method} ${host}${pathname}/${path}`] })}`,
        });
        return {
          verify: auth("POST", "verify"),
          settle: auth("POST", "settle"),
          supported: auth("GET", "supported"),
        };
      },
    }),
  });
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type VerifyOutcome =
  | { ok: true }
  | { ok: false; kind: "invalid"; reason: string }
  /** Nothing is known about the payment: the facilitator is down, or we are the problem. */
  | { ok: false; kind: "unavailable"; detail: string };

// Refusals that say nothing about the buyer's payment, and that paying again would not fix.
const NOT_THE_BUYERS_FAULT = new Set([
  "unexpected_verify_error",
  "unknown_error",
  "invalid_bazaar_extension",
  "request_blocked_by_location",
]);

export async function verifyPayment(
  config: X402Config,
  payload: PaymentPayload,
  requirements: PaymentRequirements,
  payer: string
): Promise<VerifyOutcome> {
  let result: { isValid?: boolean; invalidReason?: string; payer?: string };
  try {
    result = await client(config.facilitator, VERIFY_TIMEOUT_MS).verify(payload, requirements);
  } catch (err) {
    // The SDK throws a VerifyError, which carries a reason, when a refusal came with an
    // HTTP error status; anything else thrown is a failure to get an answer.
    const reason = (err as { invalidReason?: unknown }).invalidReason;
    if (typeof reason !== "string") return { ok: false, kind: "unavailable", detail: errorText(err) };
    result = { isValid: false, invalidReason: reason };
  }
  if (result.isValid !== true) {
    const reason = result.invalidReason || "invalid_payload";
    return NOT_THE_BUYERS_FAULT.has(reason)
      ? { ok: false, kind: "unavailable", detail: reason }
      : { ok: false, kind: "invalid", reason };
  }
  // We claim the payment under the address inside the payload, so it has to be the one the
  // signature was checked for.
  if (result.payer && result.payer.toLowerCase() !== payer) {
    return { ok: false, kind: "invalid", reason: "invalid_exact_evm_payload_signature" };
  }
  return { ok: true };
}

export type SettleOutcome =
  | { status: "SETTLED"; txHash: string }
  /** Nothing left the buyer's wallet, and nothing will. */
  | { status: "FAILED"; reason: string; txHash: string | null }
  /** It may have been paid. Never ask for the money again; the reconciler finds out. */
  | { status: "PENDING"; reason: string; txHash: string | null };

// Failures the facilitator reports although the transaction may have landed.
const INCONCLUSIVE = new Set([
  "settlement_pending",
  "settle_exact_node_failure",
  "invalid_exact_evm_verification_failed",
  "unexpected_settle_error",
  "unknown_error",
]);
// CDP's word for a transaction that was sent and reverted.
const REVERTED = "settle_exact_failed_onchain";
// The x402 reference facilitator's words for the same. Only with a transaction, whose receipt
// they go by: without one they say that sending it threw, which a lost connection does too,
// after the transaction has left.
const REVERTED_IF_NAMED = new Set(["invalid_exact_evm_transaction_failed", "invalid_transaction_state"]);

type RawSettlement = {
  success?: boolean;
  errorReason?: string;
  transaction?: string;
  statusCode?: number;
};

export function classifySettlement(raw: RawSettlement): SettleOutcome {
  const txHash = /^0x[0-9a-fA-F]{64}$/.test(raw.transaction ?? "") ? raw.transaction!.toLowerCase() : null;
  if (raw.success === true) {
    // "Paid" without the transaction that paid is not something we can record or show.
    return txHash
      ? { status: "SETTLED", txHash }
      : { status: "PENDING", reason: "settled_without_transaction", txHash: null };
  }
  const reason = raw.errorReason || "unknown_error";
  const reverted = reason === REVERTED || (txHash !== null && REVERTED_IF_NAMED.has(reason));
  const inconclusive =
    !reverted &&
    (INCONCLUSIVE.has(reason) ||
      REVERTED_IF_NAMED.has(reason) ||
      /timed_?out|timeout|pending/.test(reason) ||
      txHash !== null ||
      (raw.statusCode ?? 200) >= 500);
  return { status: inconclusive ? "PENDING" : "FAILED", reason, txHash };
}

/**
 * The status with which the facilitator turned the request away, or null when its answer
 * leaves room for the payment having been sent. It answers in x402's own format once it has
 * looked at a payment; an HTTP error in any other shape (no credentials, a quota used up, a
 * payment method missing from our account) means that it never did. The SDK reports those as
 * plain errors, so the status has to be read from the text.
 */
const NEVER_LOOKED_AT = /^Facilitator settle failed \((400|401|402|403|404|422|429)\)/;
export const refusedByFacilitator = (reason: string) => reason.startsWith("facilitator_refused_");

async function settleOnce(config: X402Config, payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleOutcome> {
  try {
    return classifySettlement(await client(config.facilitator, SETTLE_TIMEOUT_MS).settle(payload, requirements));
  } catch (err) {
    const error = err as { errorReason?: unknown; transaction?: string; statusCode?: number };
    if (typeof error.errorReason === "string") {
      return classifySettlement({ ...error, errorReason: error.errorReason, success: false });
    }
    const turnedAway = NEVER_LOOKED_AT.exec(errorText(err))?.[1];
    if (turnedAway) {
      console.error("[x402] settle call was refused", { err: errorText(err) });
      return { status: "FAILED", reason: `facilitator_refused_${turnedAway}`, txHash: null };
    }
    // A timeout, a dropped connection, an unreadable answer: the request may have arrived.
    console.error("[x402] settle call gave no answer", { err: errorText(err) });
    return { status: "PENDING", reason: "settle_outcome_unknown", txHash: null };
  }
}

export async function settlePayment(
  config: X402Config,
  payload: PaymentPayload,
  requirements: PaymentRequirements
): Promise<SettleOutcome> {
  const first = await settleOnce(config, payload, requirements);
  // The one retry the protocol asks for: the same request again makes the facilitator look
  // for the transaction it already sent. Without a transaction there is nothing to look for,
  // and a settlement that timed out has used up the time the buyer will wait.
  if (first.status !== "PENDING" || first.reason !== "settlement_pending" || !first.txHash) return first;
  const second = await settleOnce(config, payload, requirements);
  if (second.status === "SETTLED") return second;
  // A refusal now proves nothing: "nonce already used" is what success looks like the second
  // time. Nor does a revert, unless it is of the transaction we asked about. A facilitator
  // that has lost track of that one sends another, which reverts because the first one paid.
  if (second.status === "FAILED" && second.txHash === first.txHash) return second;
  return first;
}
