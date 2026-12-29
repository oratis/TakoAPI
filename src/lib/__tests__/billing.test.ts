import { beforeEach, describe, expect, it, vi } from "vitest";

// reserveCredit is the only guard between a burst of calls and a negative balance. There
// is no database in this suite, so an in-memory stand-in answers its SQL and these tests
// cover the logic around it. The SQL itself, and the concurrency it exists for, are
// covered by billing.db.test.ts, which needs a real Postgres.
type Hold = { id: string; userId: string; amountUsd: number; expired?: boolean };
const db = vi.hoisted(() => ({
  balance: null as number | null,
  holds: [] as Hold[],
  ledger: [] as { amountUsd: number; invocationId: string }[],
  log: [] as string[],
  fail: null as Error | null,
}));
const client = vi.hoisted(() => {
  const held = () => Number(db.holds.reduce((n, h) => n + h.amountUsd, 0).toFixed(6));
  const drop = (gone: (h: Hold) => boolean) => {
    const before = db.holds.length;
    db.holds = db.holds.filter((h) => !gone(h));
    return before === db.holds.length ? 0 : 1;
  };
  return {
    held,
    $queryRaw: async (sql: TemplateStringsArray, ...args: unknown[]) => {
      if (db.fail) throw db.fail;
      if (!sql.join("?").includes("WITH reserved AS")) throw new Error(`unexpected SQL: ${sql}`);
      db.log.push("hold");
      const [amount, userId, , floor] = args.map((a) => (typeof a === "string" ? a : Number(a)));
      const left = Number(((db.balance ?? 0) - held() - Number(amount)).toFixed(6));
      if (db.balance === null || left < Number(floor)) return [];
      const id = `h${db.log.length}`;
      db.holds.push({ id, userId: String(userId), amountUsd: Number(amount) });
      return [{ id }];
    },
    $executeRaw: async (sql: TemplateStringsArray, ...args: unknown[]) => {
      if (sql.join("?").includes("WITH expired AS")) {
        db.log.push("sweep");
        return drop((h) => !!h.expired);
      }
      if (sql.join("?").includes("WITH released AS")) return drop((h) => h.id === args[0]);
      throw new Error(`unexpected SQL: ${sql}`);
    },
    creditBalance: {
      createMany: async () => {
        db.log.push("createBalance");
        db.balance ??= 0;
      },
      upsert: async ({ update }: { update: { balanceUsd: { decrement: number } } }) => {
        db.balance = Number(((db.balance ?? 0) - update.balanceUsd.decrement).toFixed(6));
      },
    },
    invocation: { create: vi.fn(async () => ({ id: "inv" })), update: vi.fn(async () => ({})) },
    agent: { update: async () => ({}) },
    ledgerEntry: {
      create: async ({ data }: { data: { amountUsd: number; invocationId: string } }) => {
        db.ledger.push(data);
      },
    },
  };
});
const findUnique = vi.hoisted(() =>
  vi.fn<(args: unknown) => Promise<{ balanceUsd: unknown; heldUsd?: unknown } | null>>()
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ...client,
    creditBalance: { ...client.creditBalance, findUnique },
    $transaction: (fn: (tx: typeof client) => unknown) => fn(client),
  },
}));

import {
  computeBilledUsd,
  creditFloorUsd,
  debitInvocation,
  describeBalance,
  getBalance,
  isBillableOutcome,
  meterInvocation,
  reserveCredit,
  settleInvocation,
  startInvocation,
} from "@/lib/billing";

beforeEach(() => {
  findUnique.mockImplementation(async () =>
    db.balance === null ? null : { balanceUsd: db.balance, heldUsd: client.held() }
  );
  Object.assign(db, { balance: null, holds: [], ledger: [], log: [], fail: null });
});

describe("isBillableOutcome", () => {
  const ok = { status: 200, errorCode: null };

  it.each([null, undefined, "", "completed", "working", "submitted"])("bills %s", (taskState) => {
    expect(isBillableOutcome({ ...ok, taskState })).toBe(true);
  });

  it.each(["failed", "rejected", "canceled", "input-required", "auth-required", "unknown"])(
    "does not bill a task that ended %s, though the HTTP call succeeded",
    (taskState) => {
      expect(isBillableOutcome({ ...ok, taskState })).toBe(false);
    }
  );

  it("reads the protobuf spelling of the same states", () => {
    expect(isBillableOutcome({ ...ok, taskState: "TASK_STATE_COMPLETED" })).toBe(true);
    expect(isBillableOutcome({ ...ok, taskState: "TASK_STATE_FAILED" })).toBe(false);
    expect(isBillableOutcome({ ...ok, taskState: "TASK_STATE_INPUT_REQUIRED" })).toBe(false);
  });

  it("does not bill an error, whatever state came with it", () => {
    expect(isBillableOutcome({ status: 500, taskState: "completed" })).toBe(false);
    expect(isBillableOutcome({ status: 200, errorCode: "X", taskState: "completed" })).toBe(false);
  });
});

describe("computeBilledUsd", () => {
  it("never charges a FREE agent, whatever price is attached to it", () => {
    expect(computeBilledUsd("FREE", 1.5)).toBe(0);
    expect(computeBilledUsd("FREE", 1.5, 100)).toBe(0);
  });

  it("treats a missing price as free rather than throwing", () => {
    expect(computeBilledUsd("PER_CALL", null)).toBe(0);
    expect(computeBilledUsd("PER_CALL", undefined)).toBe(0);
  });

  it("treats an unusable price as free (fails open, not to a NaN charge)", () => {
    expect(computeBilledUsd("PER_CALL", "not a number")).toBe(0);
    expect(computeBilledUsd("PER_CALL", NaN)).toBe(0);
    expect(computeBilledUsd("PER_CALL", Infinity)).toBe(0);
    expect(computeBilledUsd("PER_CALL", {})).toBe(0);
  });

  it("refuses to bill a negative or zero price", () => {
    expect(computeBilledUsd("PER_CALL", -1)).toBe(0);
    expect(computeBilledUsd("PER_CALL", 0)).toBe(0);
  });

  it("bills unitPrice x units", () => {
    expect(computeBilledUsd("PER_CALL", 0.002)).toBe(0.002);
    expect(computeBilledUsd("PER_CALL", 0.002, 3)).toBe(0.006);
    expect(computeBilledUsd("PER_TASK", 1.25, 4)).toBe(5);
  });

  it("accepts a Prisma Decimal (anything Number() can coerce)", () => {
    const decimalLike = { toString: () => "0.25" };
    expect(computeBilledUsd("PER_CALL", decimalLike, 2)).toBe(0.5);
  });

  it("rounds to 6 decimal places, so float error never reaches the ledger", () => {
    // 0.1 * 3 is 0.30000000000000004 in IEEE-754; the ledger must see 0.3.
    expect(computeBilledUsd("PER_TOKEN", 0.1, 3)).toBe(0.3);
    expect(computeBilledUsd("PER_TOKEN", 1 / 3)).toBe(0.333333);
  });

  it("rounds a sub-micro-dollar charge down to zero", () => {
    // Consequence of the 6-dp rounding: per-token prices below 1e-6 bill nothing
    // at units=1. Change this only together with the ledger's own precision.
    expect(computeBilledUsd("PER_TOKEN", 1e-7)).toBe(0);
    expect(computeBilledUsd("PER_TOKEN", 1e-7, 100)).toBe(0.00001);
  });

  it("does not clamp units — a negative unit count credits the caller", () => {
    // Documents a gap rather than endorsing it: the gateway only ever passes
    // units >= 1 today. If a clamp is added, this expectation should become 0.
    expect(computeBilledUsd("PER_TOKEN", 1, -2)).toBe(-2);
  });
});

describe("creditFloorUsd", () => {
  const KEY = "TAKO_CREDIT_FLOOR_USD";

  it("defaults to no overdraft when unset", () => {
    vi.stubEnv(KEY, undefined);
    expect(creditFloorUsd()).toBe(0);
  });

  it("falls back to 0 for a non-numeric or empty value", () => {
    vi.stubEnv(KEY, "abc");
    expect(creditFloorUsd()).toBe(0);
    vi.stubEnv(KEY, "");
    expect(creditFloorUsd()).toBe(0);
  });

  it("accepts a negative floor (tolerating in-flight debits)", () => {
    vi.stubEnv(KEY, "-1");
    expect(creditFloorUsd()).toBe(-1);
    vi.stubEnv(KEY, "-0.5");
    expect(creditFloorUsd()).toBe(-0.5);
  });

  it("accepts a positive floor (requiring headroom)", () => {
    vi.stubEnv(KEY, "2.5");
    expect(creditFloorUsd()).toBe(2.5);
  });
});

describe("getBalance", () => {
  it("is 0 when the user has no balance row yet", async () => {
    findUnique.mockResolvedValue(null);
    await expect(getBalance("u1")).resolves.toBe(0);
  });

  it("coerces the Decimal column to a number", async () => {
    findUnique.mockResolvedValue({ balanceUsd: { toString: () => "12.5" } });
    await expect(getBalance("u1")).resolves.toBe(12.5);
  });
});

describe("reserveCredit", () => {
  const reserve = (price: unknown = 1) => reserveCredit("u1", "PER_CALL", price, 30_000);

  it("passes free, unpriced and unattributable calls without touching the database", async () => {
    db.fail = new Error("must not be called");
    const pass = { ok: true, holdId: null };
    await expect(reserveCredit("u1", "FREE", 5, 30_000)).resolves.toEqual(pass);
    await expect(reserve(null)).resolves.toEqual(pass);
    await expect(reserveCredit(null, "PER_CALL", 1, 30_000)).resolves.toEqual(pass);
    await expect(reserveCredit(undefined, "PER_CALL", 1, 30_000)).resolves.toEqual(pass);
  });

  it("holds the price without moving the balance", async () => {
    db.balance = 10;
    await expect(reserve(0.5)).resolves.toMatchObject({ ok: true, holdId: expect.any(String) });
    expect(db.balance).toBe(10);
    expect(db.holds).toMatchObject([{ userId: "u1", amountUsd: 0.5 }]);
  });

  it("counts calls still running against the balance", async () => {
    db.balance = 0.05;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await reserve(0.02));
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(results[2]).toEqual({
      ok: false,
      reason: "insufficient_credit",
      balanceUsd: 0.05,
      heldUsd: 0.04,
      requiredUsd: 0.02,
      floorUsd: 0,
    });
  });

  it("allows spending down to exactly the floor, without float drift", async () => {
    db.balance = 0.3;
    for (let i = 0; i < 3; i++) await expect(reserve(0.1)).resolves.toMatchObject({ ok: true });
    await expect(reserve(0.1)).resolves.toMatchObject({ ok: false });
  });

  it("takes one statement when there is enough credit", async () => {
    db.balance = 1;
    await reserve();
    expect(db.log).toEqual(["hold"]);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("sweeps expired holds and tries again before refusing", async () => {
    db.balance = 1;
    db.holds = [{ id: "stale", userId: "u1", amountUsd: 1, expired: true }];
    await expect(reserve()).resolves.toMatchObject({ ok: true });
    expect(db.holds.map((h) => h.id)).not.toContain("stale");
    expect(db.log).toEqual(["hold", "sweep", "hold"]);
    await expect(reserve()).resolves.toMatchObject({ ok: false });
  });

  it("rejects a caller who has never had credit, without creating a balance row", async () => {
    await expect(reserve()).resolves.toMatchObject({ ok: false, balanceUsd: 0, heldUsd: 0 });
    expect(db.balance).toBeNull();
  });

  it("honours a negative floor as overdraft, creating the row a new caller lacks", async () => {
    vi.stubEnv("TAKO_CREDIT_FLOOR_USD", "-1");
    await expect(reserve(0.6)).resolves.toMatchObject({ ok: true });
    expect(db.log).toEqual(["hold", "sweep", "hold", "createBalance", "hold"]);
    await expect(reserve(0.6)).resolves.toMatchObject({ ok: false, heldUsd: 0.6, floorUsd: -1 });
  });

  it("honours a positive floor as required headroom", async () => {
    vi.stubEnv("TAKO_CREDIT_FLOOR_USD", "5");
    db.balance = 5.25;
    await expect(reserve(0.5)).resolves.toMatchObject({ ok: false });
  });

  it("fails CLOSED, and not as a 402, when the reservation cannot be made", async () => {
    // Timeouts are what a burst produces, so failing open here would let exactly the
    // calls through that the reservation exists to stop.
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.fail = new Error("Timed out fetching a new connection from the connection pool.");
    await expect(reserve()).resolves.toEqual({
      ok: false,
      reason: "credit_unavailable",
      requiredUsd: 1,
    });
  });
});

describe("settling a reserved call", () => {
  const call = { userId: "u1", agentId: "a1", protocol: "A2A" as const, status: 200 };
  const reserve = async () => {
    db.balance = 1;
    const r = await reserveCredit("u1", "PER_CALL", 0.4, 30_000);
    return r.ok ? r.holdId : null;
  };

  it("charges once and releases the hold", async () => {
    await debitInvocation({ ...call, billedUsd: 0.4, holdId: await reserve() });
    expect(db).toMatchObject({ balance: 0.6, holds: [], ledger: [{ amountUsd: -0.4 }] });
  });

  it("releases the hold of a call that costs nothing", async () => {
    await meterInvocation({ ...call, billedUsd: 0, holdId: await reserve() });
    expect(db).toMatchObject({ balance: 1, holds: [], ledger: [] });
  });

  it.each([null, "completed", "failed"])("replaces the open stream marker on settlement (%s)", async (taskState) => {
    const id = await startInvocation(call);
    expect(client.invocation.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ taskState: "working", billedUsd: null }),
    }));
    await settleInvocation(id, { ...call, taskState });
    expect(client.invocation.update).toHaveBeenCalledWith({
      where: { id: "inv" },
      data: expect.objectContaining({ taskState }),
    });
  });

  it("does both for a stream, including one whose opening write failed", async () => {
    await settleInvocation("inv", { ...call, billedUsd: 0.4, holdId: await reserve() });
    expect(db).toMatchObject({ balance: 0.6, holds: [] });
    await settleInvocation(null, { ...call, billedUsd: 0, holdId: await reserve() });
    expect(db).toMatchObject({ balance: 1, holds: [] });
  });

  it("still charges when the hold has already expired", async () => {
    const holdId = await reserve();
    db.holds = [];
    await debitInvocation({ ...call, billedUsd: 0.4, holdId });
    expect(db.balance).toBe(0.6);
  });
});

describe("describeBalance", () => {
  it("mentions reserved credit only when there is some", () => {
    expect(describeBalance({ balanceUsd: 0, heldUsd: 0 })).toBe("$0");
    expect(describeBalance({ balanceUsd: 1, heldUsd: 0.98 })).toContain("$0.98 is reserved");
  });
});
