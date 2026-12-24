import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Opt-in like billing.db.test.ts: what matters here is SQL.
//
//   TEST_DATABASE_URL=postgresql://… npm test
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("ledger against Postgres", () => {
  let prisma: (typeof import("@/lib/prisma"))["prisma"];
  let adjustCredit: (typeof import("@/lib/creditAdjustment"))["adjustCredit"];
  let reconcileLedger: (typeof import("@/lib/ledgerReconciliation"))["reconcileLedger"];
  let adminId: string;
  let agentId: string;
  const tag = `test-${randomUUID()}`;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", url);
    ({ prisma } = await import("@/lib/prisma"));
    ({ adjustCredit } = await import("@/lib/creditAdjustment"));
    ({ reconcileLedger } = await import("@/lib/ledgerReconciliation"));
    adminId = (await prisma.user.create({ data: { name: tag } })).id;
    const agent = await prisma.agent.create({
      data: { slug: tag, name: tag, description: tag, publisherId: adminId },
    });
    agentId = agent.id;
  });

  afterAll(async () => {
    await prisma.x402Payment.deleteMany({ where: { agentId } });
    await prisma.invocation.deleteMany({ where: { agentId } });
    await prisma.agent.deleteMany({ where: { slug: tag } });
    await prisma.adminLog.deleteMany({ where: { adminId } });
    await prisma.user.deleteMany({ where: { name: tag } });
    await prisma.$disconnect();
  });

  const newUser = async () => (await prisma.user.create({ data: { name: tag } })).id;
  const adjust = (userId: string, amountUsd: number, requestId: string = randomUUID()) =>
    adjustCredit({ requestId, adminId, userId, amountUsd, reason: "goodwill credit" });
  const balanceOf = async (userId: string) =>
    Number((await prisma.creditBalance.findUnique({ where: { userId } }))?.balanceUsd ?? 0);
  const recordsFor = async (userId: string) => [
    await prisma.ledgerEntry.count({ where: { userId } }),
    await prisma.adminLog.count({ where: { targetId: userId } }),
  ];

  describe("adjustCredit", () => {
    it("moves the balance, the ledger and the audit log together", async () => {
      const userId = await newUser();
      await expect(adjust(userId, 5)).resolves.toEqual({ status: "applied", balanceUsd: 5 });
      await expect(adjust(userId, -1.5)).resolves.toEqual({ status: "applied", balanceUsd: 3.5 });
      expect(await recordsFor(userId)).toEqual([2, 2]);
      const log = await prisma.adminLog.findMany({ where: { targetId: userId } });
      expect(log.map((l) => l.detail).sort()).toEqual([
        "+$5.00: goodwill credit",
        "-$1.50: goodwill credit",
      ]);
    });

    it("applies one request once, however often it arrives at the same time", async () => {
      const userId = await newUser();
      const requestId = randomUUID();
      const results = await Promise.all(Array.from({ length: 5 }, () => adjust(userId, 5, requestId)));
      expect(results.map((r) => r.status).sort()).toEqual([
        "applied",
        ...Array(4).fill("duplicate"),
      ]);
      expect(await balanceOf(userId)).toBe(5);
      expect(await recordsFor(userId)).toEqual([1, 1]);
      await expect(adjust(userId, 6, requestId)).resolves.toEqual({ status: "mismatch" });
      await expect(adjust(await newUser(), 5, requestId)).resolves.toEqual({ status: "mismatch" });
    });

    it("cannot take away credit that running calls have reserved, and then records nothing", async () => {
      const userId = await newUser();
      await prisma.creditBalance.create({ data: { userId, balanceUsd: 5, heldUsd: 2 } });
      await expect(adjust(userId, -3.01)).resolves.toEqual({ status: "insufficient" });
      expect(await recordsFor(userId)).toEqual([0, 0]);
      await expect(adjust(userId, -3)).resolves.toMatchObject({ status: "applied", balanceUsd: 2 });
    });

    it("can repair a balance that is already negative", async () => {
      const userId = await newUser();
      await prisma.creditBalance.create({ data: { userId, balanceUsd: "-0.18" } });
      await expect(adjust(userId, 0.1)).resolves.toMatchObject({ balanceUsd: -0.08 });
    });
  });

  describe("reconcileLedger", () => {
    // Other tests leave their own mismatches behind, so look for this test's ids only.
    const findings = async (id: string) =>
      (await reconcileLedger())
        .filter((c) => c.sample.some((f) => f.id === id))
        .map((c) => [c.name, c.sample.find((f) => f.id === id)]);
    const call = (userId: string, billedUsd: number | null) =>
      prisma.invocation.create({
        data: { userId, agentId, protocol: "A2A", status: 200, billedUsd },
      });

    beforeAll(async () => {
      await prisma.creditBalance.deleteMany({ where: { user: { name: tag } } });
      await prisma.ledgerEntry.deleteMany({ where: { user: { name: tag } } });
    });

    it("stays quiet about books that balance", async () => {
      const userId = await newUser();
      await adjust(userId, 5);
      expect(await findings(userId)).toEqual([]);
    });

    it("catches a balance changed without a ledger entry, and the reverse", async () => {
      const [edited, unposted] = [await newUser(), await newUser()];
      await adjust(edited, 5);
      await prisma.creditBalance.update({ where: { userId: edited }, data: { balanceUsd: 7 } });
      await prisma.ledgerEntry.create({
        data: { userId: unposted, type: "TOPUP", amountUsd: 3 },
      });
      const name = "balance_vs_ledger";
      expect(await findings(edited)).toEqual([[name, { id: edited, expected: 5, actual: 7 }]]);
      expect(await findings(unposted)).toEqual([[name, { id: unposted, expected: 3, actual: 0 }]]);
    });

    it("catches reserved credit with no hold behind it", async () => {
      const userId = await newUser();
      await prisma.creditBalance.create({ data: { userId, heldUsd: 1 } });
      expect(await findings(userId)).toEqual([
        ["held_vs_holds", { id: userId, expected: 0, actual: 1 }],
      ]);
    });

    it("catches a call served but not charged, or charged twice", async () => {
      const userId = await newUser();
      const [free, twice] = [await call(userId, 0.02), await call(userId, 0.02)];
      const debit = { userId, type: "DEBIT" as const, amountUsd: -0.02, invocationId: twice.id };
      await prisma.ledgerEntry.createMany({ data: [debit, debit] });
      const name = "billed_vs_debited";
      expect(await findings(free.id)).toEqual([[name, { id: free.id, expected: 0.02, actual: 0 }]]);
      expect(await findings(twice.id)).toEqual([
        [name, { id: twice.id, expected: 0.02, actual: 0.04 }],
      ]);
    });

    it("catches a charge for no call at all", async () => {
      const userId = await newUser();
      const invocationId = `gone-${randomUUID()}`;
      await prisma.ledgerEntry.create({
        data: { userId, type: "DEBIT", amountUsd: -0.02, invocationId },
      });
      expect(await findings(invocationId)).toEqual([
        ["billed_vs_debited", { id: invocationId, expected: 0, actual: 0.02 }],
      ]);
    });

    it("leaves out calls paid on-chain, unless credit was taken for them too", async () => {
      const userId = await newUser();
      const onChain = await call(userId, 0.02);
      await prisma.x402Payment.create({
        data: {
          network: "eip155:84532",
          asset: "0x0",
          payer: "0x1",
          nonce: tag,
          payTo: "0x2",
          amountUsd: 0.02,
          agentId,
          validBefore: new Date(),
          invocationId: onChain.id,
        },
      });
      expect(await findings(onChain.id)).toEqual([]);
      await prisma.ledgerEntry.create({
        data: { userId, type: "DEBIT", amountUsd: -0.02, invocationId: onChain.id },
      });
      expect(await findings(onChain.id)).toEqual([
        ["billed_vs_debited", { id: onChain.id, expected: 0, actual: 0.02 }],
      ]);
    });

    it("does not report calls of a deleted user", async () => {
      expect(await findings((await call("deleted-user", 0.02)).id)).toEqual([]);
    });

    it("catches a hold left behind long ago, but not one that has only just expired", async () => {
      const userId = await newUser();
      await prisma.creditBalance.create({ data: { userId, heldUsd: 7 } });
      const hold = (amountUsd: number, minutesAgo: number) =>
        prisma.creditHold.create({
          data: { userId, amountUsd, expiresAt: new Date(Date.now() - minutesAgo * 60_000) },
        });
      const [recent, old, reported] = [await hold(1, 5), await hold(2, 120), await hold(4, 50 * 60)];
      expect(await findings(userId)).toEqual([]); // the books agree all the same
      expect(await findings(recent.id)).toEqual([]);
      expect(await findings(reported.id)).toEqual([]); // twice already
      expect(await findings(old.id)).toEqual([["stale_holds", { id: old.id, expected: 0, actual: 2 }]]);
    });
  });
});
