import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { unauthorized, parseJson, jsonError } from "@/lib/api";
import { checkRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { withRequestLog } from "@/lib/requestLog";
import { MAX_BALANCE_USD } from "@/lib/payments/intents";
import { availableRails, RAILS, startTopUp } from "@/lib/payments/rails";

// Start a credit top-up: record it, create the order with the chosen provider and hand the
// payment URL back to the client, which sends the browser there. Nothing is credited here;
// that happens on return, by webhook or by the reconciler, whichever comes first. Disabled
// (503) until at least one provider is configured and may be offered to this caller.
const schema = z.object({
  amountUsd: z.number().min(5).max(500),
  rail: z.enum(RAILS).default("paypal"),
  /** Language to return the buyer to. Not checked here: an unknown one means English. */
  locale: z.string().optional(),
});

export async function POST(req: NextRequest) {
  return withRequestLog(req, "/api/billing/topup", async (logCtx) => {
    const offered = availableRails(req.headers);
    if (offered.length === 0) return jsonError("Top-up is not available yet", 503, "TOPUP_DISABLED");

    const rl = await checkRateLimit(req, { key: "topup", windowMs: 60_000, max: 10 });
    if (!rl.ok) return rateLimitResponse(rl.retryAfterMs);

    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    const userId = session.user.id;
    logCtx.userId = userId;

    const parsed = await parseJson(req, schema);
    if (!parsed.ok) return parsed.response;
    const { rail, amountUsd, locale } = parsed.data;
    if (!offered.includes(rail)) {
      return rail === "paypal"
        ? jsonError("Top-up is not available yet", 503, "TOPUP_DISABLED")
        : jsonError("This payment method is not available", 403, "RAIL_UNAVAILABLE");
    }

    const started = await startTopUp(rail, userId, amountUsd, locale);
    if (!started.ok) {
      return started.reason === "balance_limit"
        ? jsonError(
            `This would take your balance above $${MAX_BALANCE_USD}, counting payments that are still open`,
            409,
            "BALANCE_LIMIT"
          )
        : jsonError("The payment provider could not be reached", 502, "PROVIDER_ERROR");
    }
    return NextResponse.json({ approveUrl: started.payUrl, orderId: started.providerRef });
  });
}
