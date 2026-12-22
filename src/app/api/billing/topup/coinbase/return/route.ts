import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withRequestLog } from "@/lib/requestLog";
import { errorText, logPayment } from "@/lib/payments/log";
import { syncIntent, type TopUpState } from "@/lib/payments/settle";

const BASE = process.env.NEXTAUTH_URL?.replace(/\/$/, "") || "https://takoapi.com";

// Coinbase sends the buyer here from its payment page. That proves nothing: the redirect
// means the payment was authorised, not that it completed, and anyone can type this URL.
// So ask Coinbase, and unless it says COMPLETED send the buyer to a dashboard that waits.
// https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/webhooks
export async function GET(req: NextRequest) {
  return withRequestLog(req, "/api/billing/topup/coinbase/return", async (logCtx) => {
    const params = new URL(req.url).searchParams;
    const id = params.get("intent") ?? "";
    const back = (status: "success" | "pending" | "error") =>
      NextResponse.redirect(
        `${BASE}/dashboard?topup=${status}${status === "pending" ? `&intent=${encodeURIComponent(id)}` : ""}`
      );

    const session = await auth();
    logCtx.userId = session?.user?.id ?? null;
    // Signed out in the meantime: the dashboard asks them to sign in and then keeps waiting.
    if (!session?.user?.id) return back("pending");

    const intent = await prisma.paymentIntent.findFirst({
      where: { id, userId: session.user.id, rail: "COINBASE_CHECKOUT" },
    });
    if (!intent) return back("error");
    if (intent.status === "SETTLED") return back("success");

    let state: TopUpState;
    try {
      state = await syncIntent(intent);
    } catch (err) {
      // Coinbase being slow is no reason to tell someone who just paid that it failed.
      logPayment("WARNING", "payment_provider_error", { intentId: id, err: errorText(err) });
      return back("pending");
    }
    if (state === "credited" || state === "already") return back("success");
    // Coinbase's own "it failed" redirect. A rejected payment leaves the checkout ACTIVE, so
    // without this the buyer would be told to wait for something that is not coming.
    const failed = state === "failed" || state === "expired" || (state === "pending" && params.has("failed"));
    // A mismatch is waiting for a human, not lost, so it must not read as "try again".
    return back(failed ? "error" : "pending");
  });
}
