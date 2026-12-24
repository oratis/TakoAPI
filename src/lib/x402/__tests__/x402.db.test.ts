import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationFate } from "@/lib/x402/chain";
import { FACILITATOR_URL, MockFacilitator, newBuyer, PAY_TO, paymentHeader } from "./support";

// What the mocked tests cannot show: that Postgres lets one claim through a burst, on a pool
// of two connections as in production, and that the reconciler's SQL does what it says.
// Opt-in, like billing.db.test.ts:
//
//   TEST_DATABASE_URL=postgresql://… npm test
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("x402 against Postgres", () => {
  let prisma: (typeof import("@/lib/prisma"))["prisma"];
  let message: (typeof import("@/app/v1/agents/[slug]/message/route"))["POST"];
  let reconcile: typeof import("@/lib/x402/reconcile");
  let agentId: string;
  let facilitator: MockFacilitator;
  const agentCalls = vi.fn();
  const tag = `x402-${randomUUID()}`;
  // The mocked chain's clock starts far enough back for the reconciler to look at a payment.
  const LONG_AGO = new Date(Date.now() - 20 * 60_000);

  beforeAll(async () => {
    const pooled = new URL(url!);
    pooled.searchParams.set("connection_limit", "2");
    vi.stubEnv("DATABASE_URL", pooled.toString());
    ({ prisma } = await import("@/lib/prisma"));
    ({ POST: message } = await import("@/app/v1/agents/[slug]/message/route"));
    reconcile = await import("@/lib/x402/reconcile");
    const publisher = await prisma.user.create({ data: { name: tag } });
    const agent = await prisma.agent.create({
      data: {
        slug: tag,
        name: tag,
        description: tag,
        publisherId: publisher.id,
        status: "APPROVED",
        endpointUrl: "https://agent.example/a2a",
        pricingModel: "PER_CALL",
        unitPriceUsd: "0.05",
      },
    });
    agentId = agent.id;
  });

  afterAll(async () => {
    await prisma.x402Payment.deleteMany({ where: { agentId } });
    await prisma.invocation.deleteMany({ where: { agentId } });
    await prisma.agent.deleteMany({ where: { slug: tag } });
    await prisma.user.deleteMany({ where: { name: tag } });
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "x402-" } } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    facilitator = new MockFacilitator();
    agentCalls.mockReset().mockImplementation(async () => {
      await new Promise((done) => setTimeout(done, 100));
      return Response.json({ jsonrpc: "2.0", id: 1, result: { kind: "task", status: { state: "completed" } } });
    });
    vi.stubEnv("X402_ENABLED", "true");
    vi.stubEnv("X402_PAY_TO", PAY_TO);
    vi.stubEnv("X402_NETWORK", undefined);
    vi.stubEnv("X402_FACILITATOR_URL", FACILITATOR_URL);
    vi.stubEnv("TAKO_COUNTRY_HEADER", undefined);
    vi.stubGlobal("fetch", async (target: string, init: RequestInit) =>
      String(target).startsWith(FACILITATOR_URL)
        ? facilitator.handle(String(target), JSON.parse(String(init.body)), new Headers(init.headers))
        : agentCalls()
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  // Each caller gets its own address, or the per-IP limit would end the burst early.
  const call = (headers: Record<string, string> = {}) =>
    message(
      new NextRequest("https://takoapi.example/v1", {
        method: "POST",
        body: JSON.stringify({ text: "hi" }),
        headers: { "x-forwarded-for": `10.${randomBytes(3).join(".")}`, ...headers },
      }),
      { params: Promise.resolve({ slug: tag }) }
    );
  const signed = async () => {
    const buyer = newBuyer();
    const payment = await buyer.pay(await call());
    return { payer: buyer.address.toLowerCase(), header: { "payment-signature": paymentHeader(payment) } };
  };
  const paymentsOf = (payer: string) => prisma.x402Payment.findMany({ where: { payer }, include: { invocation: true } });
  const callsCount = async () => (await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).callsCount;

  it("serves and settles one of ten identical payments sent at once", async () => {
    const { payer, header } = await signed();
    const before = await callsCount();
    const answers = await Promise.all(Array.from({ length: 10 }, () => call(header)));
    expect(answers.map((r) => r.status).sort()).toEqual([200, ...Array(9).fill(409)]);
    expect(agentCalls).toHaveBeenCalledTimes(1);
    expect(facilitator.calls.settle).toBe(1);
    const [payment, ...others] = await paymentsOf(payer);
    expect(others).toEqual([]);
    expect(payment).toMatchObject({ status: "SETTLED", userId: null, agentId });
    expect(payment.settledAt).not.toBeNull();
    expect(Number(payment.invocation!.billedUsd)).toBe(0.05);
    expect(await prisma.ledgerEntry.count({ where: { invocationId: payment.invocationId } })).toBe(0);
    expect(await callsCount()).toBe(before + 1);
  }, 30_000);

  it("runs the agent at most five times for a wallet that sends twenty payments at once", async () => {
    const buyer = newBuyer();
    const offer = await call();
    const headers = await Promise.all(
      Array.from({ length: 20 }, async () => ({ "payment-signature": paymentHeader(await buyer.pay(offer.clone())) }))
    );
    facilitator.settleModes = ["refused"];
    const answers = await Promise.all(headers.map((h) => call(h)));
    expect(answers.map((r) => r.status).sort()).toEqual([...Array(5).fill(402), ...Array(15).fill(429)]);
    expect(agentCalls).toHaveBeenCalledTimes(5);
    const payer = buyer.address.toLowerCase();
    expect(await paymentsOf(payer)).toHaveLength(5);

    facilitator.settleModes = ["ok"];
    expect([409, 429]).toContain((await call(headers[19])).status);
    await prisma.x402Payment.updateMany({ where: { payer }, data: { createdAt: new Date(Date.now() - 61 * 60_000) } });
    // One that was refused above, and is as good as new.
    const used = new Set((await paymentsOf(payer)).map((p) => p.nonce));
    const fresh = headers.find((h) => !used.has(JSON.parse(Buffer.from(h["payment-signature"], "base64").toString()).payload.authorization.nonce))!;
    expect((await call(fresh)).status).toBe(200);
  }, 30_000);

  it("serves twenty different payments at once, on two connections", async () => {
    const buyers = await Promise.all(Array.from({ length: 20 }, signed));
    const answers = await Promise.all(buyers.map(({ header }) => call(header)));
    expect(answers.map((r) => r.status)).toEqual(Array(20).fill(200));
    const payments = await prisma.x402Payment.findMany({ where: { payer: { in: buyers.map((b) => b.payer) } } });
    expect(payments).toHaveLength(20);
    expect(new Set(payments.map((p) => p.status))).toEqual(new Set(["SETTLED"]));
    expect(payments.every((p) => p.invocationId)).toBe(true);
  }, 60_000);

  /** Resolve this test's payments only: the database may hold others. */
  const reconcileWith = (fates: Record<string, AuthorizationFate>) =>
    reconcile.reconcilePayments(async () => async ({ payer }) => fates[payer] ?? { fate: "open", reason: "not mine" });
  const age = (payer: string) => prisma.x402Payment.updateMany({ where: { payer }, data: { createdAt: LONG_AGO } });

  it("prices a pending call once the chain confirms it, and only once", async () => {
    const { payer, header } = await signed();
    facilitator.settleModes = ["pending"];
    expect((await call(header)).status).toBe(200);
    let [payment] = await paymentsOf(payer);
    expect(payment).toMatchObject({ status: "PENDING", invocation: { billedUsd: null } });
    await age(payer);

    const txHash = `0x${"ab".repeat(32)}`;
    const runs = await Promise.all([1, 2, 3].map(() => reconcileWith({ [payer]: { fate: "paid", txHash } })));
    expect(runs.reduce((sum, r) => sum + r.settled, 0)).toBe(1);
    [payment] = await paymentsOf(payer);
    expect(payment).toMatchObject({ status: "SETTLED", txHash, errorReason: null });
    expect(Math.abs(Date.now() - payment.settledAt!.getTime())).toBeLessThan(60_000);
    expect(Number(payment.invocation!.billedUsd)).toBe(0.05);
  }, 30_000);

  it("writes off a pending payment that never landed, keeping the transaction it named", async () => {
    const { payer, header } = await signed();
    facilitator.settleModes = ["pending"];
    await call(header);
    const [{ txHash }] = await paymentsOf(payer);
    expect(txHash).not.toBeNull();
    await age(payer);
    await reconcileWith({ [payer]: { fate: "dead", reason: "authorization_expired" } });
    const [payment] = await paymentsOf(payer);
    expect(payment).toMatchObject({ status: "FAILED", txHash, errorReason: "authorization_expired", settledAt: null });
    expect(payment.invocation!.billedUsd).toBeNull();
  }, 30_000);

  // A crash leaves nothing behind but the claim, so the claim is all that is set up here.
  const crashed = async (createdAt: Date) => {
    const payer = newBuyer().address.toLowerCase();
    await prisma.x402Payment.create({
      data: {
        network: "eip155:84532",
        asset: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
        payer,
        nonce: `0x${randomUUID().replace(/-/g, "").repeat(2)}`,
        payTo: PAY_TO.toLowerCase(),
        amountUsd: "0.05",
        agentId,
        createdAt,
        validBefore: new Date(createdAt.getTime() + 120_000),
      },
    });
    return payer;
  };

  it("resolves claims left by a crash, before and after the money moved", async () => {
    const [unpaid, paid, running] = [await crashed(LONG_AGO), await crashed(LONG_AGO), await crashed(new Date())];
    const txHash = `0x${"cd".repeat(32)}`;
    await reconcileWith({
      [unpaid]: { fate: "dead", reason: "authorization_expired" },
      [paid]: { fate: "paid", txHash },
      [running]: { fate: "paid", txHash },
    });
    expect((await paymentsOf(unpaid))[0]).toMatchObject({ status: "VOID", settledAt: null });
    expect((await paymentsOf(paid))[0]).toMatchObject({
      status: "SETTLED",
      txHash,
      errorReason: "settled_without_record",
      invocation: null,
    });
    expect((await paymentsOf(running))[0].status).toBe("CLAIMED");
  });

  it("keeps the credit ledger check true when x402 calls are left out of it", async () => {
    // One call paid from credit, by a user of its own, next to one paid with x402.
    const { debitInvocation } = await import("@/lib/billing");
    const user = await prisma.user.create({ data: { name: tag } });
    await debitInvocation({ userId: user.id, agentId, protocol: "A2A", status: 200, billedUsd: 0.05 });
    const { header } = await signed();
    expect((await call(header)).status).toBe(200);

    const rows = await prisma.invocation.findMany({ where: { agentId }, include: { x402Payment: true } });
    const sum = (paid: boolean) =>
      rows.filter((r) => !!r.x402Payment === paid).reduce((total, r) => total + Number(r.billedUsd ?? 0), 0);
    const debits = await prisma.ledgerEntry.aggregate({
      where: { invocationId: { in: rows.map((r) => r.id) }, type: "DEBIT" },
      _sum: { amountUsd: true },
    });
    expect(sum(false)).toBe(0.05);
    expect(sum(false)).toBe(-Number(debits._sum?.amountUsd));
    expect(sum(true)).toBeGreaterThan(0);
  }, 30_000);
});
