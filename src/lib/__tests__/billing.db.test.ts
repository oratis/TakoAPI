import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The reservation is a race condition closed by one SQL statement, which a mock cannot
// check. Opt-in, because CI has no database:
//
//   TEST_DATABASE_URL=postgresql://… npm test
//
// The pool is held at two connections, as in production (src/lib/prisma.ts): that is what
// turned "waits for a lock" into "served but never charged" in the first version of this.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("credit reservations against Postgres", () => {
  let billing: typeof import("@/lib/billing");
  let prisma: (typeof import("@/lib/prisma"))["prisma"];
  let agentId: string;
  const tag = `test-${randomUUID()}`;

  beforeAll(async () => {
    const pooled = new URL(url!);
    pooled.searchParams.set("connection_limit", "2");
    vi.stubEnv("DATABASE_URL", pooled.toString());
    vi.stubEnv("TAKO_CREDIT_FLOOR_USD", undefined);
    billing = await import("@/lib/billing");
    ({ prisma } = await import("@/lib/prisma"));
    const publisher = await prisma.user.create({ data: { name: tag } });
    const agent = await prisma.agent.create({
      data: { slug: tag, name: tag, description: tag, publisherId: publisher.id },
    });
    agentId = agent.id;
  });

  afterAll(async () => {
    await prisma.invocation.deleteMany({ where: { agentId } });
    await prisma.agent.deleteMany({ where: { slug: tag } });
    await prisma.user.deleteMany({ where: { name: tag } });
    await prisma.$disconnect();
  });

  const userWith = async (balanceUsd: string | null) => {
    const user = await prisma.user.create({ data: { name: tag } });
    if (balanceUsd) await prisma.creditBalance.create({ data: { userId: user.id, balanceUsd } });
    return user.id;
  };
  const reserve = (userId: string) => billing.reserveCredit(userId, "PER_CALL", "0.02", 30_000);
  const state = async (userId: string) => {
    const [row, ledger, holds] = await Promise.all([
      prisma.creditBalance.findUnique({ where: { userId } }),
      prisma.ledgerEntry.aggregate({ where: { userId }, _sum: { amountUsd: true } }),
      prisma.creditHold.aggregate({ where: { userId }, _sum: { amountUsd: true } }),
    ]);
    return {
      balance: Number(row?.balanceUsd ?? 0),
      held: Number(row?.heldUsd ?? 0),
      ledger: Number(ledger._sum.amountUsd ?? 0),
      holds: Number(holds._sum.amountUsd ?? 0),
    };
  };
  const settle = (userId: string, holdId: string | null, billedUsd: number) =>
    billing.meterInvocation({ userId, agentId, protocol: "A2A", status: 200, billedUsd, holdId });

  it("lets exactly the affordable calls through a burst, and charges every one of them", async () => {
    const userId = await userWith("0.10");
    const outcomes = await Promise.all(
      Array.from({ length: 60 }, async () => {
        const r = await reserve(userId);
        if (r.ok) {
          await new Promise((done) => setTimeout(done, 50));
          await settle(userId, r.holdId, 0.02);
        }
        return r.ok ? "served" : r.reason;
      })
    );
    expect(outcomes.filter((o) => o === "served")).toHaveLength(5);
    expect(outcomes.filter((o) => o === "insufficient_credit")).toHaveLength(55);
    expect(await state(userId)).toEqual({ balance: 0, held: 0, ledger: -0.1, holds: 0 });
  }, 60_000);

  it("gives the credit back when the call is not billed", async () => {
    const userId = await userWith("0.02");
    for (let i = 0; i < 3; i++) {
      const r = await reserve(userId);
      expect(r.ok).toBe(true);
      expect(await state(userId)).toMatchObject({ balance: 0.02, held: 0.02, holds: 0.02 });
      if (r.ok) await settle(userId, r.holdId, 0);
    }
    expect(await state(userId)).toEqual({ balance: 0.02, held: 0, ledger: 0, holds: 0 });
  });

  it("sweeps a crashed call's hold once, and a late settlement cannot release it again", async () => {
    const userId = await userWith("0.04");
    const [late] = [await reserve(userId), await reserve(userId)];
    expect((await reserve(userId)).ok).toBe(false);
    await prisma.creditHold.updateMany({ where: { userId }, data: { expiresAt: new Date(0) } });
    const retries = await Promise.all([reserve(userId), reserve(userId), reserve(userId)]);
    expect(retries.filter((r) => r.ok)).toHaveLength(2);
    if (late.ok) await settle(userId, late.holdId, 0.02);
    expect(await state(userId)).toEqual({ balance: 0.02, held: 0.04, ledger: -0.02, holds: 0.04 });
  });

  it("holds a burst from a user with no balance row to the overdraft", async () => {
    vi.stubEnv("TAKO_CREDIT_FLOOR_USD", "-0.05");
    const userId = await userWith(null);
    const results = await Promise.all(Array.from({ length: 10 }, () => reserve(userId)));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(await state(userId)).toMatchObject({ balance: 0, held: 0.04, holds: 0.04 });
  });
});
