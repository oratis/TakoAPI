import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { chainReader } from "@/lib/x402/chain";
import { reconcilePayments } from "@/lib/x402/reconcile";

// Cron-only endpoint: resolve x402 payments whose outcome the gateway does not know, by
// reading it from the chain. Wire to Cloud Scheduler with `Authorization: Bearer <CRON_SECRET>`,
// every five minutes, and keep it running after X402_ENABLED is switched off until no
// payment is left PENDING. Costs one indexed query when there is nothing to do.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function handle(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const startedAt = Date.now();
  try {
    const summary = await reconcilePayments(chainReader);
    const result = { ...summary, durationMs: Date.now() - startedAt };
    const ok = summary.errors.length === 0 && summary.stuck === 0;
    console.log(JSON.stringify({ severity: ok ? "INFO" : "ERROR", event: "x402_reconcile_run", ...result }));
    // Non-2xx so Cloud Scheduler records a failed execution: it discards the body.
    return NextResponse.json(result, { status: ok ? 200 : 500 });
  } catch (e) {
    const message = e instanceof Error ? e.message : "reconcile failed";
    console.log(JSON.stringify({ severity: "ERROR", event: "x402_reconcile_run", errors: [message], durationMs: Date.now() - startedAt }));
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
