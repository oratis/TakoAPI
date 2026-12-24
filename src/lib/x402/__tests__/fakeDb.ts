// The database as the paid-call tests need it: the claim's unique key is enforced, the rest
// is remembered. Use as `vi.mock("@/lib/prisma", () => import("@/lib/x402/__tests__/fakeDb"))`.

type Row = Record<string, unknown>;

export const db = {
  /** The one agent there is. The slug "other" names a second one that is just like it. */
  agent: {} as Row,
  payments: [] as Row[],
  invocations: [] as Row[],
  ledger: [] as Row[],
  failInvocation: false,
  reset() {
    db.agent = { slug: "demo", endpointUrl: "https://agent.example/a2a", pricingModel: "PER_CALL", unitPriceUsd: "0.05" };
    db.payments = [];
    db.invocations = [];
    db.ledger = [];
    db.failInvocation = false;
  },
};

const sameKey = (a: Row, b: Row) => ["network", "asset", "payer", "nonce"].every((k) => a[k] === b[k]);

export const prisma = {
  agent: {
    findFirst: async ({ where }: { where: Row }) =>
      where.slug === db.agent.slug || where.slug === "other" ? { ...db.agent, id: `id-${where.slug}`, slug: where.slug } : null,
    update: async () => ({}),
  },
  x402Payment: {
    findUnique: async ({ where }: { where: { network_asset_payer_nonce: Row } }) =>
      db.payments.find((p) => sameKey(p, where.network_asset_payer_nonce)) ?? null,
    // Knows of the payer, the status and whose fault it was; x402.db.test.ts covers the rest.
    count: async ({ where }: { where: { payer: string; OR: Array<{ status: string; NOT?: { errorReason: { startsWith: string } } }> } }) =>
      db.payments.filter(
        (p) =>
          p.payer === where.payer &&
          where.OR.some((o) => o.status === p.status && !(o.NOT && String(p.errorReason).startsWith(o.NOT.errorReason.startsWith)))
      ).length,
    create: async ({ data }: { data: Row }) => {
      if (db.payments.some((p) => sameKey(p, data))) throw Object.assign(new Error("unique"), { code: "P2002" });
      const row = { id: `pay-${db.payments.length}`, status: "CLAIMED", ...data };
      db.payments.push(row);
      return row;
    },
    update: async ({ where, data }: { where: Row; data: Row }) =>
      Object.assign(db.payments.find((p) => p.id === where.id)!, data),
  },
  invocation: {
    create: async ({ data }: { data: Row }) => {
      if (db.failInvocation) throw new Error("connection lost");
      const row = { id: `inv-${db.invocations.length}`, ...data };
      db.invocations.push(row);
      return row;
    },
  },
  ledgerEntry: { create: async ({ data }: { data: Row }) => db.ledger.push(data) },
  creditBalance: { upsert: async () => ({}) },
  $executeRaw: async () => 1,
  $transaction: async (run: (tx: unknown) => unknown): Promise<unknown> => run(prisma),
};
