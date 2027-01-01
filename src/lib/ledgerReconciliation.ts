import { prisma } from "@/lib/prisma";

/** Offending ids per check in the report: enough to start looking, not a data dump. */
const SAMPLE = 20;
/** Far beyond the longest a live call can take to settle once its hold has expired. */
const STALE_HOLD_HOURS = 1;
/** Two daily runs. An old hold is reported and not repeated for ever, or it would drown out the rest. */
const STALE_HOLD_REPORTED_HOURS = 49;

type Finding = { id: string; expected: number; actual: number };
export type LedgerCheck = { name: string; count: number; sample: Finding[] };

type Row = { id: string; expected: unknown; actual: unknown; count: bigint };

const check = (name: string, rows: Row[]): LedgerCheck => ({
  name,
  count: Number(rows[0]?.count ?? 0),
  sample: rows.map((r) => ({ id: r.id, expected: Number(r.expected), actual: Number(r.actual) })),
});

/**
 * Check the money tables against each other. Read-only: a mismatch means some code path
 * moved money in a way it should not have, and "correcting" it here would hide which.
 *
 * Each check is a single statement, so it sees one snapshot and calls settling while it
 * runs cannot show up as differences. They run one after another because an instance has
 * two connections, and taking both for table scans would stall the gateway.
 */
export async function reconcileLedger(): Promise<LedgerCheck[]> {
  // What a user can spend is exactly what their ledger adds up to.
  const balances = await prisma.$queryRaw<Row[]>`
    SELECT COALESCE(b."userId", l."userId") AS "id",
           COALESCE(l.total, 0) AS "expected", COALESCE(b."balanceUsd", 0) AS "actual",
           COUNT(*) OVER () AS "count"
    FROM "CreditBalance" b
    FULL JOIN (SELECT "userId", SUM("amountUsd") AS total FROM "LedgerEntry" GROUP BY 1) l
      ON l."userId" = b."userId"
    WHERE COALESCE(b."balanceUsd", 0) <> COALESCE(l.total, 0)
    LIMIT ${SAMPLE}`;

  // What is reserved is exactly what the open holds add up to.
  const holds = await prisma.$queryRaw<Row[]>`
    SELECT b."userId" AS "id",
           COALESCE(h.total, 0) AS "expected", b."heldUsd" AS "actual",
           COUNT(*) OVER () AS "count"
    FROM "CreditBalance" b
    LEFT JOIN (SELECT "userId", SUM("amountUsd") AS total FROM "CreditHold" GROUP BY 1) h
      ON h."userId" = b."userId"
    WHERE b."heldUsd" <> COALESCE(h.total, 0)
    LIMIT ${SAMPLE}`;

  // Every billed call was charged once, for what it says it cost, and nothing else was
  // charged. Compared call by call rather than as two totals, so opposite errors cannot
  // cancel out. A call paid on-chain has an X402Payment and must have no DEBIT. Deleting a
  // user takes their ledger along but leaves the calls, so those are not a mismatch.
  const debits = await prisma.$queryRaw<Row[]>`
    SELECT COALESCE(c."id", d."invocationId", 'no invocation id') AS "id",
           COALESCE(c.due, 0) AS "expected", COALESCE(d.total, 0) AS "actual",
           COUNT(*) OVER () AS "count"
    FROM (
      SELECT i."id", CASE WHEN x."id" IS NULL THEN i."billedUsd" END AS due
      FROM "Invocation" i
      LEFT JOIN "X402Payment" x ON x."invocationId" = i."id"
      WHERE EXISTS (SELECT 1 FROM "User" u WHERE u."id" = i."userId")
    ) c
    FULL JOIN (
      SELECT "invocationId", -SUM("amountUsd") AS total
      FROM "LedgerEntry" WHERE "type" = 'DEBIT' GROUP BY 1
    ) d ON d."invocationId" = c."id"
    WHERE COALESCE(c.due, 0) <> COALESCE(d.total, 0)
    LIMIT ${SAMPLE}`;

  // A hold this old belongs to a call whose instance died before settling: the credit is
  // still reserved, and the call may have been served without being charged. It stays until
  // a later call of that user runs short of credit (releaseExpiredHolds in billing.ts).
  const stale = await prisma.$queryRaw<Row[]>`
    SELECT "id", 0 AS "expected", "amountUsd" AS "actual", COUNT(*) OVER () AS "count"
    FROM "CreditHold"
    WHERE "expiresAt" < now() - ${STALE_HOLD_HOURS}::int * interval '1 hour'
      AND "expiresAt" > now() - ${STALE_HOLD_REPORTED_HOURS}::int * interval '1 hour'
    ORDER BY "expiresAt"
    LIMIT ${SAMPLE}`;

  // Independently recompute what was owed from the immutable price and
  // verified counters. The debit check alone cannot catch a consistently
  // mispriced invocation, or two rows splitting a single charge.
  const quotes = await prisma.$queryRaw<Row[]>`
    WITH audit AS (
      SELECT i.id, i."quotedUsd", i."billedUsd" AS actual, s.state,
        CASE WHEN s.state='SETTLED' AND u.verified THEN
          round((v."inputUsd"*u."inputTokens" + v."outputUsd"*u."outputTokens") / 1000000,6)
        END AS expected,
        v.id IS DISTINCT FROM i."priceRef" OR v."modelId" IS DISTINCT FROM i."modelId" AS wrong_price,
        s.state='SETTLED' AND (i.status<>200 OR i."errorCode" IS NOT NULL OR i."taskState" IS DISTINCT FROM 'completed'
          OR u.verified IS NOT TRUE) AS invalid_outcome
      FROM "Invocation" i
      LEFT JOIN "Settlement" s ON s."invocationId"=i.id
      LEFT JOIN "PriceRevision" v ON v.id=s."revisionId"
      LEFT JOIN "UsageRecord" u ON u."invocationId"=i.id
      WHERE i."modelId" IS NOT NULL
    )
    SELECT id, COALESCE(expected,0) AS expected, COALESCE(actual,0) AS actual, COUNT(*) OVER () AS count
    FROM audit WHERE state IS NULL OR wrong_price OR invalid_outcome
      OR expected IS DISTINCT FROM actual OR actual>"quotedUsd" OR "quotedUsd" IS NULL
    LIMIT ${SAMPLE}`;
  const multiple = await prisma.$queryRaw<Row[]>`
    SELECT i.id, 1 AS expected, count(*)::int AS actual, count(*) OVER () AS count
    FROM "Invocation" i JOIN "LedgerEntry" l ON l."invocationId"=i.id
    WHERE i."modelId" IS NOT NULL AND l.type='DEBIT'
    GROUP BY i.id HAVING count(*)>1 LIMIT ${SAMPLE}`;

  return [
    check("balance_vs_ledger", balances),
    check("held_vs_holds", holds),
    check("billed_vs_debited", debits),
    check("stale_holds", stale),
    check("model_vs_quote", quotes),
    check("model_duplicate_debit", multiple),
  ];
}
