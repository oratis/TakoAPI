import { NextRequest, NextResponse } from "next/server";
import { withRequestLog } from "@/lib/requestLog";
import { verifyCoinbaseSignature } from "@/lib/payments/coinbase";
import { errorText, logPayment } from "@/lib/payments/log";
import { syncCheckout } from "@/lib/payments/settle";

// Coinbase webhook receiver for checkout.* events. The delivery is only a hint that
// something happened to a checkout: its id is all we use, and the state is fetched from
// Coinbase. Duplicates, reordering and a replay inside the signature window are therefore
// harmless. Works whether or not new crypto payments are on offer.
export async function POST(req: NextRequest) {
  return withRequestLog(req, "/api/billing/topup/coinbase/webhook", async () => {
    const raw = new Uint8Array(await req.arrayBuffer());
    if (!verifyCoinbaseSignature(raw, req.headers)) {
      logPayment("WARNING", "payment_webhook_rejected", {
        reason: process.env.COINBASE_WEBHOOK_SECRET ? "signature" : "no_secret",
      });
      return NextResponse.json({ error: "signature verification failed" }, { status: 400 });
    }

    let checkoutId: unknown;
    try {
      // "The webhook payload's top-level `id` is the checkout id":
      // https://docs.cdp.coinbase.com/coinbase-business/checkout-apis/x402-api-integration
      const event = JSON.parse(new TextDecoder().decode(raw));
      if (String(event?.eventType).startsWith("checkout.")) checkoutId = event.id;
    } catch {
      return NextResponse.json({ error: "invalid json" }, { status: 400 });
    }
    if (typeof checkoutId !== "string" || !checkoutId) return NextResponse.json({ ignored: true });

    try {
      const state = await syncCheckout(checkoutId);
      return NextResponse.json(state ? { ok: true, state } : { ignored: true });
    } catch (err) {
      // Not acknowledged, so that Coinbase delivers it again.
      logPayment("ERROR", "payment_provider_error", { providerRef: checkoutId, err: errorText(err) });
      return NextResponse.json({ error: "could not process" }, { status: 500 });
    }
  });
}
