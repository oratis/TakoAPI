import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../route";

const stubs = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock("@/lib/ledgerReconciliation", () => ({ reconcileLedger: stubs.reconcile }));

const call = (authorization?: string) =>
  GET(
    new NextRequest("https://takoapi.example/api/cron/ledger-reconcile", {
      headers: authorization ? { authorization } : {},
    })
  );

describe("ledger reconciliation cron", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const lines = () => log.mock.calls.map(([line]) => JSON.parse(String(line)));

  beforeEach(() => vi.stubEnv("CRON_SECRET", "test-only"));

  it("does nothing without the cron secret", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect(stubs.reconcile).not.toHaveBeenCalled();
  });

  it("logs one INFO line when the books agree", async () => {
    stubs.reconcile.mockResolvedValue([{ name: "balance_vs_ledger", count: 0, sample: [] }]);
    const res = await call("Bearer test-only");
    expect(await res.json()).toMatchObject({ alert: false });
    expect(lines()).toMatchObject([{ severity: "INFO", event: "ledger_reconciliation" }]);
  });

  it("logs one ERROR line naming the failed checks, and still answers 200", async () => {
    const bad = { name: "stale_holds", count: 2, sample: [{ id: "h", expected: 0, actual: 1 }] };
    stubs.reconcile.mockResolvedValue([{ name: "balance_vs_ledger", count: 0, sample: [] }, bad]);
    const res = await call("Bearer test-only");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ alert: true });
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({
      severity: "ERROR",
      event: "ledger_reconciliation",
      message: "ledger_reconciliation MISMATCH: stale_holds (2)",
    });
  });
});
