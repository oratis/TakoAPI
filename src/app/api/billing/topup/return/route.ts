import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { withRequestLog } from "@/lib/requestLog";
import { paypalConfigured } from "@/lib/paypal";
import { prisma } from "@/lib/prisma";
import { captureAndCredit } from "@/lib/topup";
import { closePaypalOrder } from "@/lib/payments/intents";
import { dashboardUrl } from "@/lib/payments/return";

// PayPal redirects the buyer here after approval with ?token=<orderId>. Capture
// + credit happen in the shared, idempotent captureAndCredit (also used by the
// webhook safety net), then we bounce back to the dashboard with a status.
//
// A buyer who backs out arrives here too, with ?cancel=1: open payments count towards the
// balance limit, so one that was called off should stop counting at once.
export async function GET(req: NextRequest) {
  return withRequestLog(req, "/api/billing/topup/return", async (logCtx) => {
    const params = new URL(req.url).searchParams;
    const back = (status: "success" | "pending" | "error" | "cancel", intentId?: string) =>
      NextResponse.redirect(dashboardUrl(params.get("locale"), status, intentId));
    if (!paypalConfigured()) return back("error");

    const orderId = params.get("token");
    const cancelled = params.has("cancel");
    if (!orderId) return back(cancelled ? "cancel" : "error");

    const session = await auth();
    logCtx.userId = session?.user?.id ?? null;

    if (cancelled) {
      if (session?.user?.id) await closePaypalOrder(orderId, session.user.id);
      return back("cancel");
    }

    const outcome = await captureAndCredit(orderId, session?.user?.id);
    if (outcome === "pending") {
      // Paid, but the money has not cleared (an eCheck takes days). The dashboard shows the
      // state of the payment it is told about.
      const intent = await prisma.paymentIntent.findUnique({
        where: { rail_providerRef: { rail: "PAYPAL", providerRef: orderId } },
        select: { id: true },
      });
      return back("pending", intent?.id ?? "");
    }
    return back(outcome === "credited" || outcome === "already" ? "success" : "error");
  });
}
