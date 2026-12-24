import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin, logAdminAction } from "@/lib/admin";
import { jsonError, parseJson } from "@/lib/api";
import { NO_STORE_HEADERS } from "@/lib/http";
import { coinbaseConfigured } from "@/lib/payments/coinbase";
import { refundTopUp } from "@/lib/payments/refund";

// Admin only: send the unused part of a crypto top-up back to the wallet that paid it.
// Also the way to follow up on a refund whose outcome is unknown: calling it again for the
// same payment looks the refund up and never starts a second one. There is no field for a
// destination, and there must not be.
const schema = z.object({
  intentId: z.uuid(),
  /** Refund at most this much. Everything unused when left out. */
  maxUsd: z.number().min(0.01).optional(),
});

const FAILURES = {
  not_found: [404, "No such payment"],
  rail_not_refundable: [400, "Only crypto top-ups can be refunded here"],
  not_paid: [409, "This payment was never credited"],
  already_refunded: [409, "This payment has already been refunded"],
  window_closed: [409, "Refunds are only possible within 24 hours of payment"],
  nothing_unused: [409, "None of this credit is unused (credit reserved by running calls does not count)"],
  in_progress: [409, "A refund of this payment is in progress; ask again in a few minutes"],
  refused: [502, "Coinbase refused the refund; the credit has been restored"],
  unknown: [
    502,
    "Coinbase did not confirm the refund. The credit stays deducted and nothing is sent twice; ask again in a few minutes",
  ],
} as const;

export async function POST(req: NextRequest) {
  return withAdmin(req, "/api/billing/refund", async (admin) => {
    const parsed = await parseJson(req, schema);
    if (!parsed.ok) return parsed.response;
    const { intentId, maxUsd } = parsed.data;
    if (!coinbaseConfigured()) return jsonError("Crypto payments are not configured", 503, "NOT_CONFIGURED");

    // Written first: once money has moved, who asked for it must already be on record.
    await logAdminAction(admin.id, "topup_refund", "payment", intentId, maxUsd ? `at most $${maxUsd}` : undefined);
    const result = await refundTopUp(intentId, maxUsd);
    if (!result.ok) {
      const [status, message] = FAILURES[result.reason];
      return jsonError(message, status, result.reason.toUpperCase());
    }
    return NextResponse.json(
      { status: result.status.toLowerCase(), refundedUsd: result.refundedUsd },
      { headers: NO_STORE_HEADERS }
    );
  }, { recheckRole: true });
}
