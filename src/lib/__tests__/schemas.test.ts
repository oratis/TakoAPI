import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_ADJUSTMENT_USD, adminCreditAdjustSchema } from "@/lib/schemas";

describe("adminCreditAdjustSchema", () => {
  const valid = { requestId: randomUUID(), amountUsd: 5, reason: "goodwill credit" };
  const accepts = (change: object) => adminCreditAdjustSchema.safeParse({ ...valid, ...change }).success;

  it("takes an amount either way, up to the limit", () => {
    for (const amountUsd of [0.01, -0.29, MAX_ADJUSTMENT_USD, -MAX_ADJUSTMENT_USD]) {
      expect(accepts({ amountUsd })).toBe(true);
    }
    for (const amountUsd of [0, 0.001, MAX_ADJUSTMENT_USD + 0.01, -MAX_ADJUSTMENT_USD - 0.01, NaN, "5"]) {
      expect(accepts({ amountUsd })).toBe(false);
    }
  });

  it("insists on a reason and on the id that makes a retry harmless", () => {
    expect(accepts({ reason: "   ok   " })).toBe(false);
    expect(accepts({ reason: undefined })).toBe(false);
    expect(accepts({ requestId: undefined })).toBe(false);
  });
});
