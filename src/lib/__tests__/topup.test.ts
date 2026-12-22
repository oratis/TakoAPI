import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureAndCredit } from "@/lib/topup";

// The PayPal side of a top-up: what is done with each answer PayPal can give. That a payment
// is credited once however many callers get this far is applyTopUp's job, and is checked
// against a real database in payments.db.test.ts.
const db = vi.hoisted(() => ({
  ledgerEntry: { findFirst: vi.fn() },
  paymentIntent: { findUnique: vi.fn(), upsert: vi.fn() },
}));
const applyTopUp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/billing", () => ({ applyTopUp }));

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const captured = (value: string, customId: string | undefined = "u1", status = "COMPLETED") => ({
  status: "COMPLETED",
  purchase_units: [{ custom_id: customId, payments: { captures: [{ id: "CAP1", status, amount: { value } }] } }],
});
let capture: () => Response;
let lookup: () => Response;
const errors = () => vi.mocked(console.error).mock.calls.flat().map(String).join("\n");

beforeEach(() => {
  vi.stubEnv("PAYPAL_CLIENT_ID", "pp");
  vi.stubEnv("PAYPAL_CLIENT_SECRET", "pp");
  vi.stubEnv("TAKO_TOPUP_FEE_PCT", "5");
  vi.spyOn(console, "error").mockImplementation(() => {});
  capture = () => json(captured("10.00"), 201);
  lookup = () => json({ status: "CREATED" });
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/token") ? json({ access_token: "t", expires_in: 3600 }) : url.endsWith("/capture") ? capture() : lookup()
  );
  db.ledgerEntry.findFirst.mockResolvedValue(null);
  db.paymentIntent.findUnique.mockResolvedValue({ id: "i1", userId: "u1", amountUsd: new Prisma.Decimal("10") });
  applyTopUp.mockResolvedValue(9.5);
});

describe("captureAndCredit", () => {
  it("captures and credits the order's intent", async () => {
    expect(await captureAndCredit("O1", "u1")).toBe("credited");
    expect(applyTopUp).toHaveBeenCalledWith("i1", { providerRef: "O1", note: "PayPal CAP1" });
  });

  it("leaves an order alone that is in the ledger, as before intents existed", async () => {
    db.ledgerEntry.findFirst.mockResolvedValue({ id: "l1" });
    expect(await captureAndCredit("O1")).toBe("already");
    expect(applyTopUp).not.toHaveBeenCalled();
  });

  it("reports the loser of a race as already credited, not as failed", async () => {
    capture = () => json({ name: "UNPROCESSABLE_ENTITY" }, 422);
    lookup = () => json(captured("10.00"));
    applyTopUp.mockResolvedValue(null);
    expect(await captureAndCredit("O1")).toBe("already");
  });

  it("credits money PayPal took earlier when the credit was never written", async () => {
    capture = () => json({ name: "UNPROCESSABLE_ENTITY" }, 422);
    lookup = () => json(captured("10.00"));
    expect(await captureAndCredit("O1")).toBe("credited");
  });

  it("does not take an uncleared or declined capture for money", async () => {
    capture = () => json({ name: "UNPROCESSABLE_ENTITY" }, 422);
    for (const status of ["PENDING", "DECLINED", "REFUNDED"]) {
      lookup = () => json(captured("10.00", "u1", status));
      expect(await captureAndCredit("O1")).toBe("failed");
    }
    expect(applyTopUp).not.toHaveBeenCalled();
  });

  it("does not credit an amount or a user that differs from the intent", async () => {
    capture = () => json(captured("1000.00"), 201);
    expect(await captureAndCredit("O1")).toBe("failed");
    capture = () => json(captured("10.00", "someone-else"), 201);
    expect(await captureAndCredit("O1")).toBe("failed");
    expect(applyTopUp).not.toHaveBeenCalled();
    expect(errors().match(/"severity":"ERROR"[^\n]*payment_mismatch/g)).toHaveLength(2);
  });

  it("records an intent for an order placed before there were any", async () => {
    db.paymentIntent.findUnique.mockResolvedValue(null);
    db.paymentIntent.upsert.mockResolvedValue({ id: "i2", userId: "u1", amountUsd: new Prisma.Decimal("10") });
    expect(await captureAndCredit("O1", "session-user")).toBe("credited");
    expect(db.paymentIntent.upsert.mock.calls[0][0].create).toMatchObject({
      userId: "u1", // the order's own custom_id wins over whoever is signed in
      rail: "PAYPAL",
      providerRef: "O1",
      amountUsd: 10,
      feeUsd: "0.50",
    });
  });

  it("says failed, so that PayPal tries again, when the credit cannot be written", async () => {
    applyTopUp.mockRejectedValue(new Error("db down"));
    expect(await captureAndCredit("O1")).toBe("failed");
    expect(errors()).toContain("money captured but crediting failed");
  });
});
