import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureAndCredit, creditCapture } from "@/lib/topup";

// The PayPal side of a top-up: what is done with each answer PayPal can give. That a payment
// is credited once however many callers get this far is applyTopUp's job, and is checked
// against a real database in payments.db.test.ts.
const db = vi.hoisted(() => ({
  ledgerEntry: { findFirst: vi.fn() },
  paymentIntent: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
}));
const applyTopUp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/billing", () => ({ applyTopUp }));

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const captured = (value: string, customId: string | undefined = "u1", status = "COMPLETED", currency_code = "USD") => ({
  status: "COMPLETED",
  purchase_units: [{ custom_id: customId, payments: { captures: [{ id: "CAP1", status, amount: { value, currency_code } }] } }],
});
let capture: () => Response;
let lookup: () => Response;
/** What was done to the intent, other than reopening it ahead of the capture. */
const changes = () => db.paymentIntent.updateMany.mock.calls.map(([call]) => call).filter((call) => call.where.id);
const errors = () => vi.mocked(console.error).mock.calls.flat().map(String).join("\n");

beforeEach(() => {
  vi.stubEnv("PAYPAL_CLIENT_ID", "pp");
  vi.stubEnv("PAYPAL_CLIENT_SECRET", "pp");
  vi.stubEnv("TAKO_TOPUP_FEE_PCT", "5");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  capture = () => json(captured("10.00"), 201);
  lookup = () => json({ status: "CREATED" });
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/token") ? json({ access_token: "t", expires_in: 3600 }) : url.endsWith("/capture") ? capture() : lookup()
  );
  db.ledgerEntry.findFirst.mockReset().mockResolvedValue(null);
  db.paymentIntent.updateMany.mockReset();
  applyTopUp.mockReset();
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

  // The order around every one of these captures reads COMPLETED.
  describe.each(["the capture reply", "a later lookup"])("going by the capture and not the order, in %s", (source) => {
    const answer = (status: string) => {
      if (source === "a later lookup") {
        capture = () => json({ name: "UNPROCESSABLE_ENTITY" }, 422);
        lookup = () => json(captured("10.00", "u1", status));
      } else {
        capture = () => json(captured("10.00", "u1", status), 201);
      }
    };

    it("waits for a payment that has not cleared, and reopens an order given up on", async () => {
      answer("PENDING");
      expect(await captureAndCredit("O1")).toBe("pending");
      expect(applyTopUp).not.toHaveBeenCalled();
      expect(changes()).toEqual([
        { where: { id: "i1", status: { in: ["EXPIRED", "FAILED"] } }, data: { status: "PENDING" } },
      ]);
      expect(errors()).toBe(""); // nothing for anybody to do
    });

    it("closes the order when PayPal did not get the money, or sent it back", async () => {
      for (const status of ["DECLINED", "FAILED", "REFUNDED"]) {
        db.paymentIntent.updateMany.mockClear();
        answer(status);
        expect(await captureAndCredit("O1")).toBe("unpaid");
        expect(changes()).toEqual([
          { where: { id: "i1", status: { in: ["CREATED", "PENDING"] } }, data: { status: "FAILED" } },
        ]);
      }
      expect(applyTopUp).not.toHaveBeenCalled();
    });

    it("leaves to a human what it cannot judge", async () => {
      for (const status of ["PARTIALLY_REFUNDED", "SOMETHING_NEW"]) {
        answer(status);
        expect(await captureAndCredit("O1")).toBe("failed");
      }
      expect(applyTopUp).not.toHaveBeenCalled();
      expect(changes()).toEqual([]);
      expect(errors().match(/"severity":"ERROR"[^\n]*payment_mismatch/g)).toHaveLength(2);
    });
  });

  it("credits a payment once it has cleared", async () => {
    const cleared = { status: "COMPLETED", captureId: "CAP1", amountUsd: 10, currency: "USD", customId: "u1" };
    expect(await creditCapture("O1", { ...cleared, status: "PENDING" })).toBe("pending");
    expect(await creditCapture("O1", cleared)).toBe("credited");
    expect(applyTopUp).toHaveBeenCalledExactlyOnceWith("i1", { providerRef: "O1", note: "PayPal CAP1" });
  });

  it("looks the order up when the reply does not show the capture", async () => {
    capture = () => json({ id: "O1", status: "COMPLETED" }, 201);
    lookup = () => json(captured("10.00"));
    expect(await captureAndCredit("O1")).toBe("credited");
    lookup = () => json({ status: "COMPLETED" });
    expect(await captureAndCredit("O1")).toBe("failed");
  });

  it("records an intent for a payment that has not cleared, or nobody would come back for it", async () => {
    db.paymentIntent.findUnique.mockResolvedValue(null);
    db.paymentIntent.upsert.mockResolvedValue({ id: "i2", userId: "u1", amountUsd: new Prisma.Decimal("10") });
    capture = () => json(captured("10.00", "u1", "PENDING"), 201);
    expect(await captureAndCredit("O1")).toBe("pending");
    expect(db.paymentIntent.upsert.mock.calls[0][0].create).toMatchObject({ providerRef: "O1", status: "PENDING" });
  });

  it("does not take a sum in another currency for dollars, not even for an order without an intent", async () => {
    db.paymentIntent.findUnique.mockResolvedValue(null);
    capture = () => json(captured("500", "u1", "COMPLETED", "JPY"), 201);
    expect(await captureAndCredit("O1", "u1")).toBe("failed");
    expect(db.paymentIntent.upsert).not.toHaveBeenCalled();
    expect(applyTopUp).not.toHaveBeenCalled();
    expect(errors()).toMatch(/payment_mismatch.*"reason":"currency"/);
  });

  it("does not credit again what the previous revision credited during a rollback", async () => {
    const cleared = { status: "COMPLETED", captureId: "CAP1", amountUsd: 10, currency: "USD", customId: "u1" };
    db.ledgerEntry.findFirst.mockResolvedValue({ id: "l1" });
    expect(await creditCapture("O1", cleared)).toBe("already");
    expect(applyTopUp).not.toHaveBeenCalled();
    expect(changes()).toMatchObject([{ where: { id: "i1" }, data: { status: "SETTLED" } }]);
  });

  it("does not take the money when the intent cannot be written", async () => {
    const taken = vi.fn(() => json(captured("10.00"), 201));
    capture = taken;
    db.paymentIntent.updateMany.mockRejectedValue(new Error("permission denied for table PaymentIntent"));
    await expect(captureAndCredit("O1")).rejects.toThrow("permission denied");
    expect(taken).not.toHaveBeenCalled();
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
    expect(errors()).toContain("payment taken but not recorded");
  });
});
