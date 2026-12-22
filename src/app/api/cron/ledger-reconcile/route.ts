import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { NO_STORE_HEADERS } from "@/lib/http";
import { reconcileLedger } from "@/lib/ledgerReconciliation";

// Cron-only, READ-ONLY endpoint: do balances, ledger, holds and invocations still agree?
//
// Alert on `jsonPayload.event="ledger_reconciliation" AND severity="ERROR"`. As with
// ingestion-health, a mismatch still answers 200: the status code reports the health of
// the check itself, so "the books are off" and "the check is broken" stay two alerts.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function handle(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  const checks = await reconcileLedger();
  const failed = checks.filter((c) => c.count > 0);
  const body = {
    checkedAt: new Date(startedAt).toISOString(),
    alert: failed.length > 0,
    checks,
    durationMs: Date.now() - startedAt,
  };

  console.log(
    JSON.stringify({
      severity: body.alert ? "ERROR" : "INFO",
      message: body.alert
        ? `ledger_reconciliation MISMATCH: ${failed.map((c) => `${c.name} (${c.count})`).join(", ")}`
        : "ledger_reconciliation ok",
      event: "ledger_reconciliation",
      ...body,
    })
  );

  return NextResponse.json(body, { headers: NO_STORE_HEADERS });
}

export const GET = handle;
