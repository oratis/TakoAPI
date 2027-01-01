import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MockCoinbase } from "./mock-coinbase";

// Crypto top-ups end to end: the real route handlers and SQL, a real Postgres, and a mock of
// the Coinbase API. Most of what matters here is a race or a crash, which a mocked database
// cannot show. Opt-in, like src/lib/__tests__/billing.db.test.ts:
//
//   TEST_DATABASE_URL=postgresql://… npm test
//
// Two connections, as in production.
const url = process.env.TEST_DATABASE_URL;

const state = vi.hoisted(() => ({ session: null as { user: { id: string; role: string } } | null }));
vi.mock("@/lib/auth", () => ({ auth: async () => state.session }));
// The gateway suite concurrently owns the expiring model reservations.
vi.mock("@/lib/gateway/settlement", () => ({ sweepSettlements: async () => 0 }));
vi.mock("@/lib/ratelimit", () => ({ checkRateLimit: async () => ({ ok: true }), rateLimitResponse: vi.fn() }));
vi.mock("@/lib/requestLog", () => ({
  withRequestLog: (_req: unknown, _path: string, handler: (ctx: object) => unknown) => handler({}),
}));

// Most tests here make dozens of round trips, each waiting for the disk. The default of five
// seconds is too short for that on a busy machine.
describe.skipIf(!url)("crypto top-ups against Postgres", { timeout: 30_000 }, () => {
  const mock = new MockCoinbase();
  const tag = `test-${randomUUID()}`;
  let mockUrl: string;
  let prisma: (typeof import("@/lib/prisma"))["prisma"];
  let billing: typeof import("@/lib/billing");
  let intents: typeof import("@/lib/payments/intents");
  let adjustCredit: (typeof import("@/lib/creditAdjustment"))["adjustCredit"];
  let reconcile: () => Promise<{ topUps: Record<string, number>; refunds: Record<string, number> }>;
  let captureAndCredit: (typeof import("@/lib/topup"))["captureAndCredit"];
  let routes: {
    topUp: typeof import("@/app/api/billing/topup/route");
    webhook: typeof import("@/app/api/billing/topup/coinbase/webhook/route");
    back: typeof import("@/app/api/billing/topup/coinbase/return/route");
    refund: typeof import("@/app/api/billing/refund/route");
    cron: typeof import("@/app/api/cron/payments/route");
    billing: typeof import("@/app/api/billing/route");
    paypalBack: typeof import("@/app/api/billing/topup/return/route");
    paypalWebhook: typeof import("@/app/api/billing/topup/webhook/route");
  };
  let agentId: string;
  let adminId: string;
  let logged: Array<Record<string, unknown>>;

  beforeAll(async () => {
    const pooled = new URL(url!);
    pooled.searchParams.set("connection_limit", "2");
    vi.stubEnv("DATABASE_URL", pooled.toString());
    vi.stubEnv("NEXTAUTH_URL", "https://takoapi.test");
    mockUrl = await mock.start();
    ({ prisma } = await import("@/lib/prisma"));
    billing = await import("@/lib/billing");
    intents = await import("@/lib/payments/intents");
    ({ adjustCredit } = await import("@/lib/creditAdjustment"));
    reconcile = (await import("@/lib/payments/reconcile")).reconcilePayments;
    ({ captureAndCredit } = await import("@/lib/topup"));
    routes = {
      topUp: await import("@/app/api/billing/topup/route"),
      webhook: await import("@/app/api/billing/topup/coinbase/webhook/route"),
      back: await import("@/app/api/billing/topup/coinbase/return/route"),
      refund: await import("@/app/api/billing/refund/route"),
      cron: await import("@/app/api/cron/payments/route"),
      billing: await import("@/app/api/billing/route"),
      paypalBack: await import("@/app/api/billing/topup/return/route"),
      paypalWebhook: await import("@/app/api/billing/topup/webhook/route"),
    };
    adminId = (await prisma.user.create({ data: { name: tag, role: "admin" } })).id;
    agentId = (
      await prisma.agent.create({ data: { slug: tag, name: tag, description: tag, publisherId: adminId } })
    ).id;
  }, 30_000);

  afterAll(async () => {
    await prisma.invocation.deleteMany({ where: { agentId } });
    await prisma.agent.deleteMany({ where: { slug: tag } });
    await prisma.adminLog.deleteMany({ where: { adminId } });
    await prisma.user.deleteMany({ where: { name: tag } });
    await prisma.$disconnect();
    await mock.stop();
  });

  beforeEach(() => {
    vi.stubEnv("CDP_API_KEY_ID", mock.apiKeyId);
    vi.stubEnv("CDP_API_KEY_SECRET", mock.apiKeySecret);
    vi.stubEnv("COINBASE_CHECKOUTS_URL", mockUrl);
    vi.stubEnv("COINBASE_WEBHOOK_SECRET", mock.webhookSecret);
    vi.stubEnv("CRON_SECRET", "cron");
    vi.stubEnv("TAKO_TOPUP_FEE_PCT", "5");
    vi.stubEnv("TAKO_CREDIT_FLOOR_USD", undefined);
    mock.requests.length = 0;
    mock.refundStatus = "PENDING";
    mock.echoReason = true;
    logged = [];
    for (const method of ["log", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...line: unknown[]) => {
        try {
          logged.push(JSON.parse(String(line[0])));
        } catch {}
      });
    }
  });

  // Whatever a test did, the books have to balance for everyone, and nobody's money may be
  // both reserved and gone.
  afterEach(async () => {
    const off = await prisma.$queryRaw<object[]>`
      SELECT u."id", b."balanceUsd", b."heldUsd", l."sum" AS "ledger", h."sum" AS "holds"
      FROM "User" u
      LEFT JOIN "CreditBalance" b ON b."userId" = u."id"
      LEFT JOIN LATERAL (SELECT COALESCE(SUM("amountUsd"), 0) AS "sum" FROM "LedgerEntry" WHERE "userId" = u."id") l ON true
      LEFT JOIN LATERAL (SELECT COALESCE(SUM("amountUsd"), 0) AS "sum" FROM "CreditHold" WHERE "userId" = u."id") h ON true
      WHERE u."name" = ${tag}
        AND (COALESCE(b."balanceUsd", 0) <> l."sum" OR COALESCE(b."heldUsd", 0) <> h."sum"
             OR b."balanceUsd" - b."heldUsd" < 0)`;
    expect(off).toEqual([]);
  });

  const events = (name: string) => logged.filter((l) => l.event === name);
  const intentOf = (id: string) => prisma.paymentIntent.findUniqueOrThrow({ where: { id } });
  const balance = async (userId: string) =>
    Number((await prisma.creditBalance.findUnique({ where: { userId } }))?.balanceUsd ?? 0);
  const ledger = async (userId: string) =>
    (await prisma.ledgerEntry.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { amountUsd: "desc" }] })).map(
      (e) => [e.type, Number(e.amountUsd)]
    );
  const age = (id: string, minutes: number) =>
    prisma.paymentIntent.update({ where: { id }, data: { createdAt: new Date(Date.now() - minutes * 60_000) } });

  const signIn = (id: string, role = "user") => void (state.session = { user: { id, role } });
  const newUser = async () => (await prisma.user.create({ data: { name: tag } })).id;
  const start = async (userId: string, amountUsd = 25) => {
    signIn(userId);
    const res = await routes.topUp.POST(
      new NextRequest("https://takoapi.test/api/billing/topup", {
        method: "POST",
        body: JSON.stringify({ amountUsd, rail: "coinbase_checkout" }),
      })
    );
    const { orderId, code } = await res.json();
    const intent = orderId && (await prisma.paymentIntent.findFirstOrThrow({ where: { providerRef: orderId } }));
    return { status: res.status, code, checkoutId: orderId as string, intentId: intent?.id as string };
  };
  const post = async ({ body, headers }: { body: string; headers: Record<string, string> }) => {
    const res = await routes.webhook.POST(
      new NextRequest("https://takoapi.test/api/billing/topup/coinbase/webhook", { method: "POST", body, headers })
    );
    return { status: res.status, body: await res.json() };
  };
  const webhook = (checkoutId: string, event = "checkout.payment.success") => post(mock.delivery(checkoutId, event));
  const comeBack = async (userId: string, intentId: string, extra = "") => {
    signIn(userId);
    const res = await routes.back.GET(
      new NextRequest(`https://takoapi.test/api/billing/topup/coinbase/return?intent=${intentId}${extra}`)
    );
    return new URL(res.headers.get("location")!).searchParams.get("topup");
  };
  /** A user with a settled $25 top-up: $23.75 of credit after the 5% fee. */
  const paidUser = async () => {
    const userId = await newUser();
    const order = await start(userId);
    mock.pay(order.checkoutId);
    expect((await webhook(order.checkoutId)).body.state).toBe("credited");
    mock.requests.length = 0;
    return { userId, ...order };
  };
  const spend = (userId: string, usd: number, holdId: string | null = null) =>
    billing.debitInvocation({ userId, agentId, protocol: "A2A", status: 200, billedUsd: usd, holdId });
  const refund = async (intentId: string, body: object = {}) => {
    signIn(adminId, "admin");
    const res = await routes.refund.POST(
      new NextRequest("https://takoapi.test/api/billing/refund", {
        method: "POST",
        body: JSON.stringify({ intentId, ...body }),
      })
    );
    return { http: res.status, ...(await res.json()) };
  };

  describe("paying", () => {
    it("credits a payment once it is confirmed, and records what was paid", async () => {
      const userId = await newUser();
      const { intentId, checkoutId } = await start(userId);
      expect(await intentOf(intentId)).toMatchObject({ status: "PENDING", providerRef: checkoutId });
      expect(mock.requests[0].key).toBe(intentId);

      expect(await comeBack(userId, intentId)).toBe("pending"); // back, but not confirmed
      expect(await balance(userId)).toBe(0);

      const { transactionHash } = mock.pay(checkoutId);
      expect(await webhook(checkoutId)).toEqual({ status: 200, body: { ok: true, state: "credited" } });
      expect(await balance(userId)).toBe(23.75);
      expect(await ledger(userId)).toEqual([["TOPUP", 25], ["TOPUP_FEE", -1.25]]);
      const intent = await intentOf(intentId);
      expect(intent).toMatchObject({ status: "SETTLED", asset: "USDC", network: "eip155:84532", txHash: transactionHash });
      expect(Math.abs(Date.now() - intent.settledAt!.getTime())).toBeLessThan(60_000); // UTC, not session time
      expect(await comeBack(userId, intentId)).toBe("success");
    });

    it("credits once for a webhook delivered five times, one after the other and at once", async () => {
      for (const deliver of [
        async (d: ReturnType<MockCoinbase["delivery"]>) => {
          const results = [];
          for (let i = 0; i < 5; i++) results.push(await post(d));
          return results;
        },
        (d: ReturnType<MockCoinbase["delivery"]>) => Promise.all(Array.from({ length: 5 }, () => post(d))),
        (d: ReturnType<MockCoinbase["delivery"]>) => Promise.all(Array.from({ length: 40 }, () => post(d))),
      ]) {
        const userId = await newUser();
        const { checkoutId } = await start(userId);
        mock.pay(checkoutId);
        const results = await deliver(mock.delivery(checkoutId, "checkout.payment.success"));
        expect(results.every((r) => r.status === 200)).toBe(true);
        expect(results.filter((r) => r.body.state === "credited")).toHaveLength(1);
        expect(await ledger(userId)).toEqual([["TOPUP", 25], ["TOPUP_FEE", -1.25]]);
      }
    });

    it("credits once when webhook, return page and reconciler get there together", async () => {
      for (let round = 0; round < 5; round++) {
        const userId = await newUser();
        const { intentId, checkoutId } = await start(userId);
        await age(intentId, 5);
        mock.pay(checkoutId);
        await Promise.all([
          webhook(checkoutId), reconcile(), comeBack(userId, intentId), webhook(checkoutId),
          comeBack(userId, intentId), reconcile(), webhook(checkoutId), webhook(checkoutId),
        ]);
        expect(await ledger(userId)).toEqual([["TOPUP", 25], ["TOPUP_FEE", -1.25]]);
      }
    });

    it("credits through the reconciler when no webhook ever comes, even with new payments switched off", async () => {
      const userId = await newUser();
      const { intentId, checkoutId } = await start(userId);
      mock.pay(checkoutId);
      vi.stubEnv("TAKO_CRYPTO_TOPUP_PAUSED", "true");
      vi.stubEnv("NODE_ENV", "production"); // no country header configured: nobody is allowed
      vi.stubEnv("TAKO_COUNTRY_HEADER", undefined);
      expect((await start(await newUser())).status).toBe(503);

      const cron = (secret: string) =>
        routes.cron.GET(new NextRequest("https://takoapi.test/api/cron/payments", { headers: { authorization: secret } }));
      expect((await cron("Bearer wrong")).status).toBe(401);
      await cron("Bearer cron");
      expect(await balance(userId)).toBe(0); // too recent, the webhook may still come
      await age(intentId, 5);
      expect(await (await cron("Bearer cron")).json()).toMatchObject({ topUps: { credited: 1 } });
      expect(await balance(userId)).toBe(23.75);
    });

    it("believes Coinbase, not the webhook", async () => {
      const userId = await newUser();
      const { checkoutId, intentId } = await start(userId);
      const d = mock.delivery(checkoutId, "checkout.payment.success");
      expect((await post(d)).body.state).toBe("pending"); // signed, says success, but unpaid
      mock.setStatus(checkoutId, "PROCESSING");
      expect((await post(d)).body.state).toBe("pending");
      mock.setStatus(checkoutId, "SOMETHING_NEW");
      expect((await post(d)).body.state).toBe("pending");
      expect(await intentOf(intentId)).toMatchObject({ status: "PENDING" });
      expect(await ledger(userId)).toEqual([]);
    });

    it("ignores unsigned deliveries, and all of them while no secret is set", async () => {
      const userId = await newUser();
      const { checkoutId } = await start(userId);
      mock.pay(checkoutId);
      mock.requests.length = 0;
      const genuine = mock.delivery(checkoutId, "checkout.payment.success");
      expect((await post(mock.delivery(checkoutId, "checkout.payment.success", { secret: "guess" }))).status).toBe(400);
      expect((await post({ ...genuine, headers: {} })).status).toBe(400);
      expect((await post(mock.delivery(checkoutId, "checkout.payment.success", { at: Date.now() - 600_000 }))).status).toBe(400);
      vi.stubEnv("COINBASE_WEBHOOK_SECRET", undefined);
      expect((await post(genuine)).status).toBe(400);
      expect(mock.requests).toEqual([]);
      expect(await ledger(userId)).toEqual([]);
      expect(events("payment_webhook_rejected")).toHaveLength(4);
    });

    it("asks for redelivery when Coinbase cannot be reached, then credits", async () => {
      const userId = await newUser();
      const { checkoutId, intentId } = await start(userId);
      mock.pay(checkoutId);
      mock.faults.get.push({ kind: "status", status: 503 }, { kind: "drop", processed: true });
      expect((await webhook(checkoutId)).status).toBe(500);
      expect(await comeBack(userId, intentId)).toBe("pending");
      expect((await webhook(checkoutId)).body.state).toBe("credited");
      expect(await balance(userId)).toBe(23.75);
    });

    it("finds the intent through the metadata when we never stored the checkout id", async () => {
      const userId = await newUser();
      const { checkoutId, intentId } = await start(userId);
      await prisma.paymentIntent.update({ where: { id: intentId }, data: { providerRef: null, status: "CREATED" } });
      mock.pay(checkoutId);
      expect((await webhook(checkoutId)).body.state).toBe("credited");
      expect(await intentOf(intentId)).toMatchObject({ status: "SETTLED", providerRef: checkoutId });
    });

    it("leaves checkouts alone that are not top-ups", async () => {
      const id = "a".repeat(24);
      mock.checkouts.set(id, { id, url: "x", status: "COMPLETED", amount: "5.00", currency: "USDC" });
      expect(await webhook(id)).toEqual({ status: 200, body: { ignored: true } });
      expect(events("payment_mismatch")).toEqual([]);
    });
  });

  describe("not paying", () => {
    it("expires and fails an intent, and still credits money that turns up later", async () => {
      for (const [remote, local, shown] of [
        ["EXPIRED", "EXPIRED", "error"],
        ["DEACTIVATED", "EXPIRED", "error"],
        ["FAILED", "FAILED", "error"],
      ]) {
        const userId = await newUser();
        const { intentId, checkoutId } = await start(userId);
        await age(intentId, 61);
        mock.setStatus(checkoutId, remote);
        await reconcile();
        expect(await intentOf(intentId)).toMatchObject({ status: local });
        expect(await comeBack(userId, intentId)).toBe(shown);
        expect(await ledger(userId)).toEqual([]);

        mock.pay(checkoutId);
        expect((await webhook(checkoutId)).body.state).toBe("credited");
        expect((await webhook(checkoutId)).body.state).toBe("already");
        expect(await balance(userId)).toBe(23.75);
      }
    });

    it("says so when Coinbase sends the buyer back from a rejected payment", async () => {
      const userId = await newUser();
      const { intentId, checkoutId } = await start(userId);
      expect(await comeBack(userId, intentId, "&failed=1")).toBe("error");
      mock.pay(checkoutId);
      expect(await comeBack(userId, intentId, "&failed=1")).toBe("success");
    });

    it("does not show or settle somebody else's payment on the return page", async () => {
      const { intentId, checkoutId } = await start(await newUser());
      mock.pay(checkoutId);
      expect(await comeBack(await newUser(), intentId)).toBe("error");
      expect(await intentOf(intentId)).toMatchObject({ status: "PENDING" });
    });

    it("closes an order the provider never confirmed creating", async () => {
      const userId = await newUser();
      mock.faults.create.push({ kind: "status", status: 500 }, { kind: "status", status: 500 });
      expect(await start(userId)).toMatchObject({ status: 502, code: "PROVIDER_ERROR" });
      expect(await prisma.paymentIntent.findMany({ where: { userId } })).toMatchObject([{ status: "FAILED" }]);

      const orphan = await intents.openIntent({ userId, rail: "COINBASE_CHECKOUT", amountUsd: "5", feeUsd: "0" });
      await age(orphan!, 20); // the instance died before it could call Coinbase
      await reconcile();
      expect(await intentOf(orphan!)).toMatchObject({ status: "EXPIRED" });
    });

    it("reports open payments it cannot ask about once the credentials are gone", async () => {
      const { intentId } = await start(await newUser());
      await age(intentId, 5);
      vi.stubEnv("CDP_API_KEY_ID", undefined);
      expect((await reconcile()).topUps.unreachable).toBeGreaterThanOrEqual(1);
      expect(events("payment_unresolved")).toContainEqual(
        expect.objectContaining({ severity: "ERROR", reason: "no_credentials", intentId })
      );
      expect(await intentOf(intentId)).toMatchObject({ status: "PENDING" });
    });
  });

  it("does not credit a payment that does not fit the intent, and says so every time", async () => {
    const settlement = { totalAmount: "25.00", feeAmount: "0", netAmount: "25.00", currency: "USDC" };
    for (const [reason, changes] of [
      ["amount", { amount: "2.50" }],
      ["amount", { settlement: { ...settlement, totalAmount: "24.99" } }],
      ["currency", { currency: "EURC" }],
      ["currency", { settlement: { ...settlement, currency: "USD" } }],
      ["metadata", { metadata: { intentId: randomUUID() } }],
      ["metadata", { metadata: undefined }],
      ["refunded_before_credit", { status: "REFUNDED" }],
    ] as const) {
      const userId = await newUser();
      const { intentId, checkoutId } = await start(userId);
      await age(intentId, 5);
      mock.pay(checkoutId, changes);
      logged = [];
      expect([reason, await webhook(checkoutId)]).toEqual([reason, { status: 200, body: { ok: true, state: "mismatch" } }]);
      expect(await comeBack(userId, intentId)).toBe("pending");
      await reconcile();
      expect(events("payment_mismatch").length).toBeGreaterThanOrEqual(3);
      expect(events("payment_mismatch")[0]).toMatchObject({ severity: "ERROR", reason, intentId, providerRef: checkoutId });
      expect(await intentOf(intentId)).toMatchObject({ status: "PENDING" });
      expect(await ledger(userId)).toEqual([]);
      await intents.closeIntent(intentId, "FAILED"); // the human
    }
  });

  describe("the $2,000 limit", () => {
    it("counts open payments on every rail, also when they are opened at once", async () => {
      vi.stubEnv("TAKO_TOPUP_FEE_PCT", undefined);
      const userId = await newUser();
      const open = (rail: "PAYPAL" | "COINBASE_CHECKOUT") =>
        intents.openIntent({ userId, rail, amountUsd: "500", feeUsd: "0" });
      const ids = await Promise.all(
        Array.from({ length: 12 }, (_, i) => open(i % 2 ? "PAYPAL" : "COINBASE_CHECKOUT"))
      );
      expect(ids.filter(Boolean)).toHaveLength(4); // exactly $2,000 is allowed
      expect(await start(userId, 5)).toMatchObject({ status: 409, code: "BALANCE_LIMIT" });

      const id = ids.find(Boolean)!;
      await prisma.paymentIntent.update({ where: { id }, data: { rail: "PAYPAL", providerRef: `${tag}-order` } });
      await intents.closePaypalOrder(`${tag}-order`, "somebody-else");
      expect((await start(userId, 5)).status).toBe(409);
      await intents.closePaypalOrder(`${tag}-order`, userId);
      expect((await start(userId, 5)).status).toBe(200);
    });

    it("counts the balance, and what a top-up adds after the fee", async () => {
      const userId = await newUser();
      await adjustCredit({ requestId: randomUUID(), adminId, userId, amountUsd: 1981, reason: "test" });
      expect((await start(userId, 21)).status).toBe(409); // + 19.95
      expect((await start(userId, 20)).status).toBe(200); // + 19.00
    });
  });

  describe("refunds", () => {
    it("sends the unused credit back without the fee, and closes when the chain confirms", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      expect(await refund(intentId)).toMatchObject({ http: 200, status: "pending", refundedUsd: 23.75 });
      expect(mock.refundsSent(checkoutId)).toMatchObject([{ amount: "23.75", currency: "USDC" }]);
      expect(await balance(userId)).toBe(0);
      expect(await ledger(userId)).toEqual([["TOPUP", 25], ["TOPUP_FEE", -1.25], ["REFUND", -23.75]]);
      expect(await intentOf(intentId)).toMatchObject({ status: "SETTLED", refundStatus: "PENDING" });

      mock.decideRefund(checkoutId, "COMPLETED");
      await webhook(checkoutId, "checkout.refund.success");
      const [{ transactionHash }] = mock.refundsSent(checkoutId);
      expect(await intentOf(intentId)).toMatchObject({
        status: "REFUNDED", refundStatus: "COMPLETED", refundTxHash: transactionHash,
      });
      expect(await refund(intentId)).toMatchObject({ http: 200, status: "completed" });
      expect(mock.refundsSent(checkoutId)).toHaveLength(1);
      expect(events("refund_unrecorded")).toEqual([]);
      expect(await prisma.adminLog.count({ where: { adminId, targetId: intentId, action: "topup_refund" } })).toBe(2);
    });

    it("leaves out what was spent and what a running call has reserved", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      await spend(userId, 10.123456);
      const call = await billing.reserveCredit(userId, "PER_CALL", "2.50", 30_000);
      expect(call.ok).toBe(true);
      // 23.75 - 10.123456 - 2.50 = 11.126544, rounded down to cents
      expect(await refund(intentId)).toMatchObject({ http: 200, refundedUsd: 11.12 });
      const row = await prisma.creditBalance.findUniqueOrThrow({ where: { userId } });
      expect([Number(row.balanceUsd), Number(row.heldUsd)]).toEqual([2.506544, 2.5]);
      if (call.ok) await spend(userId, 2.5, call.holdId); // the running call can still be paid
      expect(await balance(userId)).toBe(0.006544);
      expect(mock.refundsSent(checkoutId)).toMatchObject([{ amount: "11.12" }]);
    });

    it("refuses when nothing is unused, it is too late, it was never paid, or it is PayPal", async () => {
      const spent = await paidUser();
      await spend(spent.userId, 23.75);
      expect(await refund(spent.intentId)).toMatchObject({ http: 409, code: "NOTHING_UNUSED" });

      const late = await paidUser();
      await prisma.paymentIntent.update({
        where: { id: late.intentId },
        data: { settledAt: new Date(Date.now() - 24.1 * 3_600_000) },
      });
      expect(await refund(late.intentId)).toMatchObject({ http: 409, code: "WINDOW_CLOSED" });
      expect(await balance(late.userId)).toBe(23.75);

      const unpaid = await start(await newUser());
      expect(await refund(unpaid.intentId)).toMatchObject({ http: 409, code: "NOT_PAID" });
      const paypal = await intents.openIntent({ userId: late.userId, rail: "PAYPAL", amountUsd: "5", feeUsd: "0" });
      expect(await refund(paypal!)).toMatchObject({ http: 400, code: "RAIL_NOT_REFUNDABLE" });
      expect(await refund(randomUUID())).toMatchObject({ http: 404 });
      expect(mock.requests.filter((r) => r.op === "refund")).toEqual([]);
    });

    it("is for admins only, and has no say in where the money goes", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      const ask = () =>
        routes.refund.POST(
          new NextRequest("https://takoapi.test/api/billing/refund", { method: "POST", body: JSON.stringify({ intentId }) })
        );
      signIn(userId);
      expect((await ask()).status).toBe(403);
      state.session = null;
      expect((await ask()).status).toBe(401);
      signIn(userId, "admin"); // a session from before the role was taken away
      expect((await ask()).status).toBe(403);
      expect(mock.refundsSent(checkoutId)).toEqual([]);
      await refund(intentId, { address: "0xattacker", maxUsd: 1 });
      expect(mock.requests.find((r) => r.op === "refund")!.body).toEqual({
        amount: "1.00", currency: "USDC", reason: expect.stringMatching(/^TakoAPI refund [0-9a-f-]{36}$/),
      });
    });

    it("happens once for many requests at the same time", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      const results = await Promise.all(Array.from({ length: 10 }, () => refund(intentId)));
      expect(results.filter((r) => r.http === 200).length).toBeGreaterThanOrEqual(1);
      expect(mock.refundsSent(checkoutId)).toHaveLength(1);
      expect(await balance(userId)).toBe(0);
    });

    it("never takes credit from under calls being started at the same moment", async () => {
      for (let round = 0; round < 10; round++) {
        const { userId, intentId } = await paidUser();
        const [result, ...calls] = await Promise.all([
          refund(intentId),
          ...Array.from({ length: 6 }, () => billing.reserveCredit(userId, "PER_CALL", "5", 30_000)),
        ]);
        const held = calls.filter((c) => c.ok).length * 5;
        const row = await prisma.creditBalance.findUniqueOrThrow({ where: { userId } });
        expect(Number(row.heldUsd)).toBe(held);
        const refunded = result.http === 200 ? result.refundedUsd : 0;
        expect(Number(row.balanceUsd)).toBeCloseTo(23.75 - refunded, 6);
        expect(refunded + held).toBeLessThanOrEqual(23.75); // afterEach checks it is not overdrawn
      }
    }, 60_000);

    it("gives the credit back when Coinbase refuses, and can be tried again", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      mock.faults.refund.push({ kind: "status", status: 400 });
      expect(await refund(intentId)).toMatchObject({ http: 502, code: "REFUSED" });
      expect(await balance(userId)).toBe(23.75);
      expect(events("refund_refused")).toMatchObject([{ severity: "ERROR", intentId }]);
      expect(await refund(intentId)).toMatchObject({ http: 200, refundedUsd: 23.75 });
      const keys = mock.requests.filter((r) => r.op === "refund").map((r) => r.key);
      expect(new Set(keys).size).toBe(2);
      expect(mock.refundsSent(checkoutId)).toHaveLength(1);
    });

    it("gives the credit back once when an accepted refund fails later", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      await refund(intentId);
      mock.decideRefund(checkoutId, "FAILED");
      await Promise.all([
        webhook(checkoutId, "checkout.refund.failed"), reconcile(),
        webhook(checkoutId, "checkout.refund.failed"), reconcile(),
      ]);
      expect(await balance(userId)).toBe(23.75);
      expect(await intentOf(intentId)).toMatchObject({ status: "SETTLED", refundStatus: "FAILED" });
    });

    // The dangerous one. `processed` is what really happened; the caller sees no difference.
    it("does not refund twice when the answer got lost after the money was sent", async () => {
      for (const fault of [
        { kind: "drop", processed: true },
        { kind: "garbage", processed: true },
      ] as const) {
        const { userId, intentId, checkoutId } = await paidUser();
        mock.faults.refund.push(fault);
        expect(await refund(intentId)).toMatchObject({ http: 502, code: "UNKNOWN" });
        expect(await balance(userId)).toBe(0); // stays taken
        expect(events("refund_unknown").at(-1)).toMatchObject({ severity: "ERROR", intentId });

        expect(await refund(intentId)).toMatchObject({ http: 200, status: "pending", refundedUsd: 23.75 });
        expect(await refund(intentId)).toMatchObject({ http: 200, status: "pending" });
        expect(mock.refundsSent(checkoutId)).toHaveLength(1);
        expect(mock.requests.filter((r) => r.op === "refund")).toHaveLength(1); // looked up, not asked again
        expect(await balance(userId)).toBe(0);
      }
    });

    it("asks again with the same key, and not at once, when the request never arrived", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      mock.faults.refund.push({ kind: "drop", processed: false });
      expect(await refund(intentId)).toMatchObject({ code: "UNKNOWN" });
      expect(await refund(intentId)).toMatchObject({ http: 409, code: "IN_PROGRESS" });
      expect(mock.refundsSent(checkoutId)).toHaveLength(0);

      const later = () =>
        prisma.paymentIntent.update({ where: { id: intentId }, data: { refundRequestedAt: new Date(Date.now() - 11 * 60_000) } });
      await later();
      logged = [];
      await reconcile(); // reports it, does not act on it
      expect(events("refund_unknown")).toMatchObject([{ severity: "ERROR", intentId }]);
      expect(mock.refundsSent(checkoutId)).toHaveLength(0);

      const results = await Promise.all(Array.from({ length: 5 }, () => refund(intentId)));
      expect(results.filter((r) => r.http === 200).length).toBeGreaterThanOrEqual(1);
      const keys = mock.requests.filter((r) => r.op === "refund").map((r) => r.key);
      expect(keys).toHaveLength(2);
      expect(new Set(keys).size).toBe(1);
      expect(mock.refundsSent(checkoutId)).toHaveLength(1);
      expect(await balance(userId)).toBe(0);
    });

    it("does not take a refusal for an answer after an attempt that got none", async () => {
      const { userId, intentId } = await paidUser();
      mock.faults.refund.push({ kind: "drop", processed: false }, { kind: "status", status: 400 });
      await refund(intentId);
      await prisma.paymentIntent.update({ where: { id: intentId }, data: { refundRequestedAt: new Date(0) } });
      expect(await refund(intentId)).toMatchObject({ code: "UNKNOWN" });
      expect(await balance(userId)).toBe(0);
      expect(await intentOf(intentId)).toMatchObject({ refundStatus: "REQUESTED", refundAttempts: 2 });
    });

    it("holds still when it cannot tell whether a listed refund is ours", async () => {
      const { userId, intentId, checkoutId } = await paidUser();
      mock.echoReason = false;
      mock.faults.refund.push({ kind: "drop", processed: true });
      await refund(intentId);
      await prisma.paymentIntent.update({ where: { id: intentId }, data: { refundRequestedAt: new Date(0) } });
      expect(await refund(intentId)).toMatchObject({ code: "UNKNOWN" });
      expect(mock.refundsSent(checkoutId)).toHaveLength(1);
      expect(await balance(userId)).toBe(0);
      expect(events("refund_unrecorded")).toMatchObject([{ severity: "ERROR", intentId }]);
    });

    it("does not start without credentials", async () => {
      const { userId, intentId } = await paidUser();
      vi.stubEnv("CDP_API_KEY_SECRET", undefined);
      expect(await refund(intentId)).toMatchObject({ http: 503 });
      expect(await balance(userId)).toBe(23.75);
    });
  });

  describe("PayPal", () => {
    // PayPal captures an order once and answers every other attempt with 422. The order reads
    // COMPLETED from then on, whatever became of the money: that is the capture's own status.
    const paypal = (userId: string, captured: string | null = null, onCapture = "COMPLETED") => {
      const order = { captured, gone: false };
      const json = (body: object, http = 200) => new Response(JSON.stringify(body), { status: http });
      const body = () => ({
        status: order.captured ? "COMPLETED" : "APPROVED",
        purchase_units: [{
          custom_id: userId,
          payments: { captures: order.captured ? [{ id: "CAP", status: order.captured, amount: { value: "25.00", currency_code: "USD" } }] : [] },
        }],
      });
      const captures = vi.fn();
      vi.stubEnv("PAYPAL_CLIENT_ID", "pp");
      vi.stubEnv("PAYPAL_CLIENT_SECRET", "pp");
      vi.stubEnv("PAYPAL_WEBHOOK_ID", "wh");
      vi.stubGlobal("fetch", async (target: string) => {
        if (target.endsWith("/token")) return json({ access_token: "t", expires_in: 3600 });
        if (target.endsWith("/verify-webhook-signature")) return json({ verification_status: "SUCCESS" });
        if (!target.endsWith("/capture")) return order.gone ? json({ name: "RESOURCE_NOT_FOUND" }, 404) : json(body());
        if (order.captured) return json({ name: "UNPROCESSABLE_ENTITY" }, 422);
        captures();
        order.captured = onCapture;
        return json(body(), 201);
      });
      return { captures, order };
    };
    const newOrder = async (userId: string, orderId: string, minutes = 0) => {
      const id = (await intents.openIntent({ userId, rail: "PAYPAL", amountUsd: "25.00", feeUsd: "1.25" }))!;
      await intents.markPending(id, orderId);
      if (minutes) await age(id, minutes);
      return id;
    };
    const paypalReturn = async (userId: string, orderId: string) => {
      signIn(userId);
      const res = await routes.paypalBack.GET(new NextRequest(`https://takoapi.test/api/billing/topup/return?token=${orderId}`));
      return Object.fromEntries(new URL(res.headers.get("location")!).searchParams);
    };
    const paypalWebhook = async (orderId: string) => {
      const res = await routes.paypalWebhook.POST(
        new NextRequest("https://takoapi.test/api/billing/topup/webhook", {
          method: "POST",
          headers: { "paypal-transmission-id": "1", "paypal-transmission-sig": "s", "paypal-cert-url": "c" },
          body: JSON.stringify({ event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: orderId } }),
        })
      );
      return { status: res.status, body: await res.json() };
    };

    it("credits an order once when return and webhook race, with or without an intent", async () => {
      for (const withIntent of [true, false]) {
        const userId = await newUser();
        const orderId = `${tag}-${withIntent}`;
        if (withIntent) await newOrder(userId, orderId);
        const { captures } = paypal(userId);
        const outcomes = await Promise.all(Array.from({ length: 6 }, () => captureAndCredit(orderId, userId)));
        expect(captures).toHaveBeenCalledTimes(1);
        expect(outcomes.filter((o) => o === "credited")).toHaveLength(1);
        expect(await ledger(userId)).toEqual([["TOPUP", 25], ["TOPUP_FEE", -1.25]]);
        expect(await captureAndCredit(orderId, userId)).toBe("already");
      }
    });

    it("is reconciled too: a captured order is credited, an unpaid one lapses uncharged", async () => {
      const userId = await newUser();
      const paid = await newOrder(userId, `${tag}-paid`, 5);
      paypal(userId, "COMPLETED");
      await reconcile();
      expect(await intentOf(paid)).toMatchObject({ status: "SETTLED" });

      const approved = await newOrder(userId, `${tag}-approved`, 60);
      const { captures } = paypal(userId);
      await reconcile();
      expect(await intentOf(approved)).toMatchObject({ status: "PENDING" });
      await age(approved, 361);
      await reconcile();
      expect(await intentOf(approved)).toMatchObject({ status: "EXPIRED" });
      expect(captures).not.toHaveBeenCalled();
    });

    it("credits an eCheck when it clears, days later, and until then says it is pending", async () => {
      const userId = await newUser();
      const orderId = `${tag}-echeck`;
      const id = await newOrder(userId, orderId);
      const { captures, order } = paypal(userId, null, "PENDING");
      const seen = await Promise.all([paypalReturn(userId, orderId), paypalWebhook(orderId), paypalReturn(userId, orderId)]);
      expect(seen).toEqual([
        { topup: "pending", intent: id },
        { status: 200, body: { ok: true, outcome: "pending" } },
        { topup: "pending", intent: id },
      ]);
      expect(captures).toHaveBeenCalledTimes(1);
      const listed = await (await routes.billing.GET(new NextRequest("https://takoapi.test/api/billing"))).json();
      expect(listed).toMatchObject({ balanceUsd: 0, topUps: [{ id, rail: "PAYPAL", status: "PENDING" }] });

      await age(id, 3 * 24 * 60);
      await reconcile();
      expect(await intentOf(id)).toMatchObject({ status: "PENDING" });
      expect(await ledger(userId)).toEqual([]);
      expect(events("payment_unresolved")).toEqual([]);
      await age(id, 15 * 24 * 60); // no longer normal, but never given up on
      await reconcile();
      expect(await intentOf(id)).toMatchObject({ status: "PENDING" });
      expect(events("payment_unresolved")).toMatchObject([{ severity: "ERROR", intentId: id }]);

      order.captured = "COMPLETED";
      await Promise.all([reconcile(), paypalReturn(userId, orderId), paypalWebhook(orderId), reconcile()]);
      expect(await intentOf(id)).toMatchObject({ status: "SETTLED" });
      expect(await ledger(userId)).toEqual([["TOPUP", 25], ["TOPUP_FEE", -1.25]]);
      expect(await paypalReturn(userId, orderId)).toEqual({ topup: "success" });
    });

    it("does not lose an uncleared payment for an order it had given up on", async () => {
      const userId = await newUser();
      const orderId = `${tag}-late`;
      const id = await newOrder(userId, orderId, 5);
      await intents.closePaypalOrder(orderId, userId); // called off, and then paid after all
      const { order } = paypal(userId, null, "PENDING");
      expect(await paypalWebhook(orderId)).toMatchObject({ status: 200, body: { outcome: "pending" } });
      expect(await intentOf(id)).toMatchObject({ status: "PENDING" });
      order.captured = "COMPLETED";
      await reconcile();
      expect(await balance(userId)).toBe(23.75);
    });

    it("credits nothing for a declined payment, whoever finds out", async () => {
      const userId = await newUser();
      const id = await newOrder(userId, `${tag}-declined`);
      paypal(userId, null, "DECLINED");
      expect(await paypalReturn(userId, `${tag}-declined`)).toEqual({ topup: "error" });
      expect(await paypalWebhook(`${tag}-declined`)).toEqual({ status: 200, body: { ok: true, outcome: "unpaid" } });
      expect(await intentOf(id)).toMatchObject({ status: "FAILED" });

      const later = await newOrder(userId, `${tag}-bounced`, 60);
      paypal(userId, "DECLINED"); // an eCheck that bounced
      await reconcile();
      expect(await intentOf(later)).toMatchObject({ status: "FAILED" });
      expect(await ledger(userId)).toEqual([]);
    });

    it("does not credit twice what the previous revision credited during a rollback", async () => {
      const userId = await newUser();
      const orderId = `${tag}-rollback`;
      const id = await newOrder(userId, orderId, 60);
      // As the code before intents did it: the ledger and the balance, and no word to the intent.
      await prisma.ledgerEntry.create({ data: { userId, type: "TOPUP", amountUsd: 25, providerRef: orderId } });
      await prisma.creditBalance.create({ data: { userId, balanceUsd: 25 } });
      paypal(userId, "COMPLETED");
      await Promise.all([reconcile(), reconcile(), paypalReturn(userId, orderId)]);
      expect(await balance(userId)).toBe(25);
      expect(await ledger(userId)).toEqual([["TOPUP", 25]]);
      expect(await intentOf(id)).toMatchObject({ status: "SETTLED" });
    });

    it("says so when an order it was still waiting for is gone, and is quiet about unpaid ones", async () => {
      const userId = await newUser();
      const [unpaid, waiting] = [await newOrder(userId, `${tag}-unpaid`, 370), await newOrder(userId, `${tag}-gone`, 3 * 24 * 60)];
      paypal(userId).order.gone = true;
      await reconcile();
      expect(await intentOf(unpaid)).toMatchObject({ status: "EXPIRED" });
      expect(await intentOf(waiting)).toMatchObject({ status: "EXPIRED" });
      expect(events("payment_unresolved")).toMatchObject([{ severity: "ERROR", reason: "order_gone", intentId: waiting }]);
    });

    it("reopens an order that was called off before it takes the money for it", async () => {
      const userId = await newUser();
      const orderId = `${tag}-second-thoughts`;
      const id = await newOrder(userId, orderId);
      await intents.closePaypalOrder(orderId, userId);
      const { captures } = paypal(userId);
      let atCapture: string | undefined;
      const answer = globalThis.fetch;
      vi.stubGlobal("fetch", async (target: string) => {
        if (target.endsWith("/capture")) atCapture = (await intentOf(id)).status;
        return answer(target);
      });
      expect(await captureAndCredit(orderId, userId)).toBe("credited");
      expect(captures).toHaveBeenCalledTimes(1);
      expect(atCapture).toBe("PENDING"); // so that a crash right here would be followed up

      const old = await newOrder(userId, `${tag}-reloaded`, 3 * 24 * 60);
      await intents.closePaypalOrder(`${tag}-reloaded`, userId);
      await intents.reopenPaypalOrder(`${tag}-reloaded`);
      expect(await intentOf(old)).toMatchObject({ status: "EXPIRED" });
    });

    it("counts a payment that takes days towards the limit, but not one nobody follows up", async () => {
      const userId = await newUser();
      const id = await newOrder(userId, `${tag}-days`, 3 * 24 * 60);
      await prisma.paymentIntent.update({ where: { id }, data: { amountUsd: 1990 } });
      const more = () => intents.openIntent({ userId, rail: "PAYPAL", amountUsd: "20", feeUsd: "0" });
      expect(await more()).toBeNull();
      await prisma.paymentIntent.update({ where: { id }, data: { updatedAt: new Date(Date.now() - 25 * 3_600_000) } });
      expect(await more()).not.toBeNull();
    });
  });
});
