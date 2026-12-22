import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MockCoinbase } from "./mock-coinbase";

// What is decided about money on each answer Coinbase can give, without a database so that
// it runs in CI. Whether the SQL behind those decisions holds up under concurrency is for
// payments.db.test.ts.
const db = vi.hoisted(() => ({
  paymentIntent: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
const applyTopUp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/billing", () => ({ applyTopUp }));
vi.mock("@/lib/requestLog", () => ({
  withRequestLog: (_req: unknown, _path: string, handler: (ctx: object) => unknown) => handler({}),
}));

const { POST } = await import("@/app/api/billing/topup/coinbase/webhook/route");
const { createCheckout } = await import("@/lib/payments/coinbase");
const { reconcilePayments } = await import("@/lib/payments/reconcile");
const { refundTopUp } = await import("@/lib/payments/refund");

const mock = new MockCoinbase();
let url: string;
let logged: Array<Record<string, unknown>>;
beforeAll(async () => void (url = await mock.start()));
afterAll(() => mock.stop());
beforeEach(() => {
  vi.stubEnv("CDP_API_KEY_ID", mock.apiKeyId);
  vi.stubEnv("CDP_API_KEY_SECRET", mock.apiKeySecret);
  vi.stubEnv("COINBASE_CHECKOUTS_URL", url);
  vi.stubEnv("COINBASE_WEBHOOK_SECRET", mock.webhookSecret);
  logged = [];
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...line: unknown[]) => void logged.push(JSON.parse(String(line[0]))));
  }
  mock.requests.length = 0;
  mock.echoReason = true;
  applyTopUp.mockReset().mockResolvedValue(23.75);
  db.$queryRaw.mockReset().mockResolvedValue([]);
  db.paymentIntent.updateMany.mockReset().mockResolvedValue({ count: 1 });
  db.paymentIntent.findMany.mockReset().mockResolvedValue([]);
  db.paymentIntent.findFirst.mockReset().mockResolvedValue(null);
});

const payment = async (over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  const checkout = await createCheckout({
    intentId: id,
    amountUsd: "25.00",
    expiresAt: new Date(Date.now() + 3_600_000),
    returnUrl: "https://takoapi.test/r",
    failUrl: "https://takoapi.test/f",
  });
  const intent = {
    id, userId: "u1", rail: "COINBASE_CHECKOUT", status: "PENDING", providerRef: checkout.id,
    amountUsd: new Prisma.Decimal("25"), feeUsd: new Prisma.Decimal("1.25"), refundedUsd: new Prisma.Decimal(0),
    refundStatus: null, refundKey: null, refundRef: null, refundAttempts: 0, refundRequestedAt: null,
    createdAt: new Date(Date.now() - 300_000), settledAt: null, ...over,
  };
  db.paymentIntent.findUnique.mockResolvedValue(intent);
  mock.requests.length = 0;
  return { intent, checkoutId: checkout.id };
};
const deliver = async (checkoutId: string, opts = {}) => {
  const { body, headers } = mock.delivery(checkoutId, "checkout.payment.success", opts);
  const res = await POST(new NextRequest("https://takoapi.test/webhook", { method: "POST", body, headers }));
  return { status: res.status, body: await res.json() };
};
const closed = () => db.paymentIntent.updateMany.mock.calls.map(([q]) => q.data.status).filter(Boolean);

describe("a webhook", () => {
  it("credits what Coinbase confirms", async () => {
    const { intent, checkoutId } = await payment();
    const { transactionHash } = mock.pay(checkoutId);
    expect((await deliver(checkoutId)).body.state).toBe("credited");
    expect(applyTopUp).toHaveBeenCalledWith(intent.id, {
      providerRef: checkoutId, note: `USDC via Coinbase ${checkoutId}`,
      asset: "USDC", network: "eip155:84532", txHash: transactionHash,
    });
  });

  it("credits nothing on its own word", async () => {
    const { checkoutId } = await payment();
    for (const status of ["ACTIVE", "PROCESSING", "SOMETHING_NEW"]) {
      mock.setStatus(checkoutId, status);
      expect((await deliver(checkoutId)).body.state).toBe("pending");
    }
    expect(closed()).toEqual([]);
    mock.setStatus(checkoutId, "EXPIRED");
    expect((await deliver(checkoutId)).body.state).toBe("expired");
    expect(closed()).toEqual(["EXPIRED"]);
    expect(applyTopUp).not.toHaveBeenCalled();
  });

  it("is not even looked up with a bad signature", async () => {
    const { checkoutId } = await payment();
    mock.pay(checkoutId);
    expect((await deliver(checkoutId, { secret: "guess" })).status).toBe(400);
    vi.stubEnv("COINBASE_WEBHOOK_SECRET", undefined);
    expect((await deliver(checkoutId)).status).toBe(400);
    expect(mock.requests).toEqual([]);
    expect(applyTopUp).not.toHaveBeenCalled();
  });

  it("is refused when we cannot finish, so that it comes again", async () => {
    const { checkoutId } = await payment();
    mock.pay(checkoutId);
    mock.faults.get.push({ kind: "status", status: 503 });
    expect((await deliver(checkoutId)).status).toBe(500);
    applyTopUp.mockRejectedValueOnce(new Error("db down"));
    expect((await deliver(checkoutId)).status).toBe(500);
    expect((await deliver(checkoutId)).status).toBe(200);
  });

  it.each([
    ["amount", { amount: "2.50" }],
    ["amount", { settlement: { totalAmount: "24.99", feeAmount: "0", netAmount: "24.99", currency: "USDC" } }],
    ["currency", { currency: "EURC" }],
    ["metadata", { metadata: { intentId: "another" } }],
    ["metadata", { metadata: undefined }],
    ["refunded_before_credit", { status: "PARTIALLY_REFUNDED" }],
  ])("does not credit a payment with a different %s, and leaves it open for a human", async (reason, changes) => {
    const { intent, checkoutId } = await payment();
    mock.pay(checkoutId, changes);
    expect((await deliver(checkoutId)).body.state).toBe("mismatch");
    expect(applyTopUp).not.toHaveBeenCalled();
    expect(closed()).toEqual([]);
    expect(logged).toMatchObject([{ severity: "ERROR", event: "payment_mismatch", reason, intentId: intent.id }]);
  });
});

describe("the reconciler", () => {
  it("credits a paid checkout nobody told us about", async () => {
    const { intent, checkoutId } = await payment();
    db.paymentIntent.findMany.mockResolvedValueOnce([intent]);
    mock.pay(checkoutId);
    vi.stubEnv("TAKO_CRYPTO_TOPUP_PAUSED", "true");
    expect((await reconcilePayments()).topUps).toEqual({ credited: 1 });
  });

  it("goes on after one that fails, and reports what it cannot ask about", async () => {
    const { intent, checkoutId } = await payment();
    mock.pay(checkoutId);
    mock.faults.get.push({ kind: "status", status: 500 });
    db.paymentIntent.findMany.mockResolvedValueOnce([intent, intent]);
    expect((await reconcilePayments()).topUps).toEqual({ error: 1, credited: 1 });

    vi.stubEnv("CDP_API_KEY_ID", undefined);
    db.paymentIntent.findMany.mockResolvedValueOnce([intent]);
    expect((await reconcilePayments()).topUps).toEqual({ unreachable: 1 });
    expect(logged).toContainEqual(expect.objectContaining({ severity: "ERROR", reason: "no_credentials" }));
    expect(closed()).toEqual([]);
  });
});

// $queryRaw runs twice at most: to take the credit, and to give it back. The second call is
// the one that must not happen unless Coinbase has certainly not paid.
describe("a refund", () => {
  const settled = async () => {
    const p = await payment({ status: "SETTLED", settledAt: new Date() });
    mock.pay(p.checkoutId);
    db.$queryRaw.mockResolvedValueOnce([{ providerRef: p.checkoutId, refundedUsd: new Prisma.Decimal("23.75") }]);
    db.$queryRaw.mockResolvedValue([{ id: p.intent.id }]);
    return p;
  };
  const creditReturned = () => db.$queryRaw.mock.calls.length > 1;

  it("sends exactly what was taken", async () => {
    const { intent, checkoutId } = await settled();
    expect(await refundTopUp(intent.id)).toEqual({ ok: true, status: "PENDING", refundedUsd: 23.75 });
    expect(mock.refundsSent(checkoutId)).toMatchObject([{ amount: "23.75" }]);
    expect(creditReturned()).toBe(false);
  });

  it("sends nothing when no credit could be taken", async () => {
    const { intent, checkoutId } = await settled();
    db.$queryRaw.mockReset().mockResolvedValue([]);
    expect(await refundTopUp(intent.id)).toEqual({ ok: false, reason: "nothing_unused" });
    expect(mock.refundsSent(checkoutId)).toEqual([]);
  });

  it("returns the credit after a definite no", async () => {
    const { intent } = await settled();
    mock.faults.refund.push({ kind: "status", status: 400 });
    expect(await refundTopUp(intent.id)).toEqual({ ok: false, reason: "refused" });
    expect(creditReturned()).toBe(true);
  });

  it("keeps the credit when the outcome is unknown, whatever really happened", async () => {
    for (const fault of [
      { kind: "drop", processed: true },
      { kind: "drop", processed: false },
      { kind: "garbage", processed: true },
      { kind: "status", status: 409 },
      { kind: "status", status: 503 },
    ] as const) {
      db.$queryRaw.mockReset();
      const { intent } = await settled();
      mock.faults.refund.push(fault);
      expect(await refundTopUp(intent.id)).toEqual({ ok: false, reason: "unknown", refundedUsd: 23.75 });
      expect(creditReturned()).toBe(false);
    }
  });

  it("keeps the credit when Coinbase does not answer in time", { timeout: 20_000 }, async () => {
    const { intent, checkoutId } = await settled();
    mock.faults.refund.push({ kind: "hang", processed: true });
    expect(await refundTopUp(intent.id)).toEqual({ ok: false, reason: "unknown", refundedUsd: 23.75 });
    expect(creditReturned()).toBe(false);
    expect(mock.refundsSent(checkoutId)).toHaveLength(1);
  });

  it("of unknown outcome is looked up before it is asked for again, with the same key", async () => {
    const { intent, checkoutId } = await settled();
    const open = { ...intent, refundStatus: "REQUESTED", refundKey: randomUUID(), refundedUsd: new Prisma.Decimal("23.75") };
    db.paymentIntent.findUnique.mockResolvedValue(open);
    db.paymentIntent.updateMany.mockResolvedValueOnce({ count: 0 }); // too soon, or someone else is at it
    expect(await refundTopUp(intent.id)).toMatchObject({ reason: "in_progress" });
    expect(mock.refundsSent(checkoutId)).toEqual([]);

    mock.faults.refund.push({ kind: "status", status: 400 }); // proves nothing by now
    expect(await refundTopUp(intent.id)).toMatchObject({ reason: "unknown" });
    expect(await refundTopUp(intent.id)).toMatchObject({ ok: true, status: "PENDING" });
    expect(await refundTopUp(intent.id)).toMatchObject({ ok: true, status: "PENDING" }); // found, not repeated
    const sent = mock.requests.filter((r) => r.op === "refund");
    expect(sent.map((r) => r.key)).toEqual([open.refundKey, open.refundKey]);
    expect(mock.refundsSent(checkoutId)).toHaveLength(1);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
