import { prisma } from "@/lib/prisma";

/** Offending ids per check in the report: enough to start looking, not a data dump. */
const SAMPLE = 20;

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

  // Every billed call was charged once, for what it says it cost. Compared call by call
  // rather than as two totals, so opposite errors cannot cancel out. Calls paid on-chain
  // have an X402Payment instead of a DEBIT, and deleting a user takes their ledger along
  // but leaves the calls, so neither is a mismatch.
  const debits = await prisma.$queryRaw<Row[]>`
    SELECT i."id", i."billedUsd" AS "expected", COALESCE(d.total, 0) AS "actual",
           COUNT(*) OVER () AS "count"
    FROM "Invocation" i
    LEFT JOIN (
      SELECT "invocationId", -SUM("amountUsd") AS total
      FROM "LedgerEntry" WHERE "type" = 'DEBIT' GROUP BY 1
    ) d ON d."invocationId" = i."id"
    WHERE COALESCE(i."billedUsd", 0) <> COALESCE(d.total, 0)
      AND NOT EXISTS (SELECT 1 FROM "X402Payment" x WHERE x."invocationId" = i."id")
      AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = i."userId")
    LIMIT ${SAMPLE}`;

  return [
    check("balance_vs_ledger", balances),
    check("held_vs_holds", holds),
    check("billed_vs_debited", debits),
  ];
}
