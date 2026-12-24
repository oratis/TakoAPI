import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { reconcilePayments } from "@/lib/payments/reconcile";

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
  const summary = await reconcilePayments();
  return NextResponse.json({ ...summary, durationMs: Date.now() - startedAt, ranAt: new Date().toISOString() });
}

export const GET = handle;
export const POST = handle;
