import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { z } from "zod";
import { bazaarListing } from "./bazaar";
import type { PaymentOffer } from "./config";

// Reads the buyer's PAYMENT-SIGNATURE and checks it against what we asked for, before
// anything is sent to the facilitator. Everything compared here comes from our own current
// offer; the copy of the requirements inside the payment is only ever compared, never used.

const hex = (digits: number) => z.string().regex(new RegExp(`^0x[0-9a-fA-F]{${digits}}$`));
// One spelling per number. Leading zeros would sign the same value under a different text.
const uint = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);

const paymentSchema = z.object({
  x402Version: z.literal(2),
  resource: z.looseObject({ url: z.string() }).optional(),
  accepted: z.looseObject({
    scheme: z.string(),
    network: z.string(),
    amount: z.string(),
    asset: z.string(),
    payTo: z.string(),
    maxTimeoutSeconds: z.number(),
    extra: z.record(z.string(), z.unknown()).optional(),
  }),
  // Strict, so that a Permit2 or any later variant of `exact` is refused rather than
  // forwarded: its replay protection is not the (payer, nonce) pair we claim.
  payload: z.strictObject({
    // Not 65 bytes: a smart contract wallet signs with as many as it likes.
    signature: z.string().regex(/^0x([0-9a-fA-F]{2}){1,8192}$/),
    authorization: z.strictObject({
      from: hex(40),
      to: hex(40),
      value: uint,
      validAfter: uint,
      validBefore: uint,
      nonce: hex(64),
    }),
  }),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

/** A payment that matches the offer. Hex is lower-cased: this is the identity it is claimed under. */
export type AcceptedPayment = {
  payer: string;
  nonce: string;
  validBefore: Date;
  /** What the facilitator is asked about: the buyer's signature, and otherwise our own words. */
  facilitatorPayload: PaymentPayload;
};

export type PaymentCheck =
  | { ok: true; payment: AcceptedPayment }
  | { ok: false; malformed: boolean; reason: string };

const reject = (reason: string): PaymentCheck => ({ ok: false, malformed: false, reason });

/** The first way in which the accepted terms differ from ours, as an x402 error code. */
function termsMismatch(accepted: z.infer<typeof paymentSchema>["accepted"], ours: PaymentRequirements): string | null {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (accepted.scheme !== ours.scheme) return "invalid_scheme";
  if (accepted.network !== ours.network) return "invalid_network";
  if (
    !same(accepted.asset, ours.asset) ||
    !same(accepted.payTo, ours.payTo) ||
    accepted.amount !== ours.amount ||
    accepted.maxTimeoutSeconds !== ours.maxTimeoutSeconds ||
    (accepted.extra?.name ?? ours.extra.name) !== ours.extra.name ||
    (accepted.extra?.version ?? ours.extra.version) !== ours.extra.version
  ) {
    return "invalid_payment_requirements";
  }
  return null;
}

/** Longest validity accepted. The reconciler can write off an unspent payment only once it expired. */
const MAX_VALIDITY_SECONDS = 3600;

/**
 * Check a payment against the offer. `minValiditySeconds` is how long it still has to be
 * spendable: the call runs before the settlement, so a payment about to expire would buy an
 * answer that can then never be paid for.
 */
export function checkPayment(
  decoded: unknown,
  offer: PaymentOffer,
  minValiditySeconds: number,
  nowMs: number = Date.now()
): PaymentCheck {
  const parsed = paymentSchema.safeParse(decoded);
  if (!parsed.success) {
    const versionOnly = parsed.error.issues.every((issue) => issue.path[0] === "x402Version");
    return { ok: false, malformed: true, reason: versionOnly ? "invalid_x402_version" : "invalid_payload" };
  }
  const { accepted, payload, resource, extensions } = parsed.data;
  const { authorization } = payload;
  const ours = offer.requirements;

  const mismatch = termsMismatch(accepted, ours);
  if (mismatch) return reject(mismatch);
  // Not signed, so this only catches honest mistakes, such as a client replaying the payment
  // it made for another agent. The amount and the recipient below are what is signed.
  if (resource && resource.url !== offer.resource.url) return reject("invalid_payment_requirements");
  if (authorization.to.toLowerCase() !== ours.payTo.toLowerCase()) {
    return reject("invalid_exact_evm_payload_recipient_mismatch");
  }
  if (authorization.value !== ours.amount) return reject("invalid_exact_evm_payload_authorization_value");

  const now = Math.floor(nowMs / 1000);
  const validBefore = Number(authorization.validBefore);
  if (Number(authorization.validAfter) > now) {
    return reject("invalid_exact_evm_payload_authorization_valid_after");
  }
  if (validBefore < now + minValiditySeconds || validBefore > now + MAX_VALIDITY_SECONDS) {
    return reject("invalid_exact_evm_payload_authorization_valid_before");
  }

  return {
    ok: true,
    payment: {
      payer: authorization.from.toLowerCase(),
      nonce: authorization.nonce.toLowerCase(),
      validBefore: new Date(validBefore * 1000),
      facilitatorPayload: {
        x402Version: 2,
        resource: offer.resource,
        accepted: ours,
        payload,
        // Our description, not the client's copy of it, and only if the client sent it back:
        // that is how the protocol says "this payment may be used for discovery".
        ...(extensions?.bazaar && bazaarListing() ? { extensions: offer.extensions } : {}),
      },
    },
  };
}
