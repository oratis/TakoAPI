import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationFate } from "@/lib/x402/chain";

// Which fate leads to which record, and what an operator is told. That the SQL does it is
// checked against Postgres in x402.db.test.ts.

const db = vi.hoisted(() => ({ findMany: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { x402Payment: { findMany: db.findMany }, $queryRaw: db.resolve } }));
const chain = vi.hoisted(() => ({ reader: vi.fn() }));
vi.mock("@/lib/x402/chain", () => ({ chainReader: chain.reader }));

import { GET } from "@/app/api/cron/x402-reconcile/route";
import { reconcilePayments } from "@/lib/x402/reconcile";

const MINUTE = 60_000;
const payment = (status: "CLAIMED" | "PENDING", changes: Record<string, unknown> = {}) => ({
  id: "p1",
  network: "eip155:84532",
  asset: "0xasset",
  payer: "0xpayer",
  nonce: "0xnonce",
  payTo: "0xus",
  amountUsd: new Prisma.Decimal("0.05"),
  status,
  txHash: null,
  userId: null,
  createdAt: new Date(Date.now() - 10 * MINUTE),
  validBefore: new Date(Date.now() - 8 * MINUTE),
  ...changes,
});
const written = () => db.resolve.mock.calls.map(([, status]) => status);
const run = (fate: AuthorizationFate) => reconcilePayments(async () => async () => fate);
let logged: Array<{ severity: string; message: string }>;

beforeEach(() => {
  logged = [];
  vi.spyOn(console, "log").mockImplementation((line) => void logged.push(JSON.parse(line)));
  db.findMany.mockReset().mockResolvedValue([]);
  db.resolve.mockReset().mockResolvedValue([{ count: 1 }]);
  chain.reader.mockReset();
});

describe("reconcilePayments", () => {
  it.each([
    ["PENDING", { fate: "paid", txHash: "0x1" }, "SETTLED", "INFO"],
    ["CLAIMED", { fate: "paid", txHash: "0x1" }, "SETTLED", "ERROR"], // charged, and maybe never answered
    ["PENDING", { fate: "dead", reason: "authorization_expired" }, "FAILED", "WARNING"],
    ["CLAIMED", { fate: "dead", reason: "authorization_expired" }, "VOID", "WARNING"],
  ] as const)("%s, found %o, becomes %s", async (was, fate, becomes, severity) => {
    db.findMany.mockResolvedValue([payment(was)]);
    const summary = await run(fate);
    expect(written()).toEqual([becomes]);
    expect(logged).toEqual([expect.objectContaining({ severity, was })]);
    expect(summary).toMatchObject({ found: 1, open: 0, stuck: 0, errors: [] });
  });

  it("leaves an open payment alone, and raises the alarm once waiting cannot help", async () => {
    const open = { fate: "open", reason: "transaction_not_found" } as const;
    db.findMany.mockResolvedValue([payment("PENDING")]);
    expect(await run(open)).toMatchObject({ open: 1, stuck: 0 });
    expect(logged).toEqual([]);
    db.findMany.mockResolvedValue([payment("PENDING", { createdAt: new Date(Date.now() - 180 * MINUTE) })]);
    expect(await run(open)).toMatchObject({ open: 1, stuck: 1 });
    expect(logged[0].severity).toBe("ERROR");
    expect(written()).toEqual([]);
  });

  it("does not count what another run resolved first", async () => {
    db.findMany.mockResolvedValue([payment("PENDING")]);
    db.resolve.mockResolvedValue([{ count: 0 }]);
    expect(await run({ fate: "paid", txHash: "0x1" })).toMatchObject({ settled: 0 });
    expect(logged).toEqual([]);
  });

  it("leaves calls that may still be running out of it", async () => {
    await run({ fate: "paid", txHash: "0x1" });
    const [claimed] = db.findMany.mock.calls[0][0].where.OR.filter((c: { status: string }) => c.status === "CLAIMED");
    expect(Date.now() - claimed.createdAt.lt.getTime()).toBeGreaterThanOrEqual(5 * MINUTE);
  });

  it("goes on after an unreadable payment and after an unreachable network", async () => {
    db.findMany.mockResolvedValue([
      payment("PENDING", { id: "bad" }),
      payment("PENDING", { id: "elsewhere", network: "eip155:8453" }),
      payment("PENDING", { id: "good" }),
    ]);
    const summary = await reconcilePayments(async (network) => {
      if (!network.testnet) throw new Error("node down\n\nURL: https://rpc.example/v2/s3cret-key");
      let first = true;
      return async () => {
        if (first) {
          first = false;
          throw new Error("rate limited");
        }
        return { fate: "paid", txHash: "0x1" };
      };
    });
    expect(summary).toMatchObject({ settled: 1, errors: ["bad: rate limited", "eip155:8453: node down"] });
  });
});

describe("the cron route", () => {
  const get = (authorization?: string) =>
    GET(new NextRequest("https://takoapi.example/api/cron/x402-reconcile", { headers: authorization ? { authorization } : {} }));

  beforeEach(() => vi.stubEnv("CRON_SECRET", "s3cret"));

  it("is closed without the secret", async () => {
    expect((await get()).status).toBe(401);
    expect(db.findMany).not.toHaveBeenCalled();
  });

  it("keeps resolving payments after x402 is switched off", async () => {
    vi.stubEnv("X402_ENABLED", undefined);
    vi.stubEnv("X402_PAY_TO", undefined);
    db.findMany.mockResolvedValue([payment("PENDING")]);
    chain.reader.mockResolvedValue(async () => ({ fate: "paid", txHash: "0x1" }));
    const res = await get("Bearer s3cret");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ found: 1, settled: 1 });
  });

  it("reports a failed run when the chain cannot be read", async () => {
    db.findMany.mockResolvedValue([payment("PENDING")]);
    chain.reader.mockRejectedValue(new Error("node down"));
    expect((await get("Bearer s3cret")).status).toBe(500);
  });
});
