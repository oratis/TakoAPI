import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { reconcilePayments } from "@/lib/payments/reconcile";
import { sweepSettlements } from "@/lib/gateway/settlement";

// Cron-only endpoint: settle or expire top-ups still open, and follow up on refunds under
// way. Wire to Cloud Scheduler every 10 minutes with `Authorization: Bearer <CRON_SECRET>`.
// Keep it running after crypto payments are switched off, until nothing is open any more.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function handle(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const startedAt = Date.now();
  // The two queues share a schedule. A provider outage must not strand
  // expired gateway reservations, or the reverse.
  const [payments, gateway] = await Promise.allSettled([reconcilePayments(), sweepSettlements()]);
  if (gateway.status === "rejected") console.error("[payments] gateway settlement sweep failed");
  if (payments.status === "rejected") throw payments.reason;
  return NextResponse.json(
    {
      ...payments.value,
      gatewayReleased: gateway.status === "fulfilled" ? gateway.value : null,
      durationMs: Date.now() - startedAt,
      ranAt: new Date().toISOString(),
    },
    { status: gateway.status === "fulfilled" ? 200 : 500 }
  );
}

export const GET = handle;
export const POST = handle;
