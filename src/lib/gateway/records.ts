import { Prisma } from "@prisma/client";
import { z } from "zod";
import { completedStates, pendingStates, type CallOutcome } from "@/lib/first-call";
import { prisma } from "@/lib/prisma";

const day = 86_400_000;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const filterSchema = z.object({
  from: z.iso.date().optional(),
  until: z.iso.date().optional(),
  type: z.enum(["agent", "model"]).optional(),
  target: z.string().min(1).max(160).optional(),
  key: id.optional(),
  id: id.optional(),
  outcome: z.enum(["completed", "failed", "pending"]).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function readFilters(params: URLSearchParams) {
  const parsed = filterSchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return null;
  const f = parsed.data;
  const until = f.until ? new Date(f.until) : new Date(Math.floor(Date.now() / day) * day + day);
  const from = f.from ? new Date(f.from) : new Date(until.getTime() - 14 * day);
  const days = (until.getTime() - from.getTime()) / day;
  if (!Number.isInteger(days) || days < 1 || days > 92) return null;
  let cursor: { at: Date; id: string } | undefined;
  if (f.cursor) {
    const [time, identity] = Buffer.from(f.cursor, "base64url").toString().split("|");
    if (!z.iso.datetime().safeParse(time).success || !id.safeParse(identity).success) return null;
    cursor = { at: new Date(time), id: identity };
  }
  return { ...f, from, until, days, cursor };
}

type Filters = NonNullable<ReturnType<typeof readFilters>>;

// Keep the REST log and the grouped report on the same expression. The
// historical Agent-only endpoint uses the same first-call state vocabulary.
const outcome = Prisma.sql`CASE
  WHEN i.status NOT BETWEEN 200 AND 299 OR i."errorCode" IS NOT NULL THEN 'failed'
  WHEN lower(trim(i."taskState")) IN (${Prisma.join(pendingStates)}) THEN 'pending'
  WHEN i."taskState" IS NULL OR lower(trim(i."taskState")) IN (${Prisma.join(completedStates)})
    THEN CASE WHEN i.status = 202 THEN 'pending' ELSE 'completed' END
  ELSE 'failed' END`;

const targetId = Prisma.sql`coalesce(i."modelId",a.slug)`;
const sources = Prisma.sql`FROM "Invocation" i
  LEFT JOIN "Agent" a ON a.id=i."agentId"
  LEFT JOIN "GatewayModel" m ON m.id=i."modelId"
  LEFT JOIN "UsageRecord" u ON u."invocationId"=i.id AND u.verified
  LEFT JOIN "Settlement" s ON s."invocationId"=i.id
  LEFT JOIN "X402Payment" x ON x."invocationId"=i.id`;

function where(userId: string, f: Filters) {
  const conditions = [
    Prisma.sql`i."userId"=${userId}`,
    // Prisma binds Date as timestamptz, while createdAt stores UTC wall time.
    Prisma.sql`i."createdAt" >= ${f.from.toISOString()}::timestamp AND i."createdAt" < ${f.until.toISOString()}::timestamp`,
  ];
  if (f.key) conditions.push(Prisma.sql`i."apiKeyId"=${f.key}`);
  if (f.target) conditions.push(Prisma.sql`${targetId}=${f.target}`);
  if (f.type)
    conditions.push(
      f.type === "agent" ? Prisma.sql`i."agentId" IS NOT NULL` : Prisma.sql`i."modelId" IS NOT NULL`
    );
  if (f.id) conditions.push(Prisma.sql`i.id=${f.id}`);
  if (f.outcome) conditions.push(Prisma.sql`(${outcome})=${f.outcome}`);
  return Prisma.join(conditions, " AND ");
}

export type RequestRow = {
  id: string;
  target: string;
  name: string;
  kind: "agent" | "model";
  protocol: string;
  outcome: CallOutcome;
  status: number;
  taskState: string | null;
  latencyMs: number | null;
  billedUsd: string | null;
  errorCode: string | null;
  createdAt: string;
  inputTokens: number | null;
  outputTokens: number | null;
  settlement: string | null;
  collector: string;
  streaming: boolean;
};
const selectLog = Prisma.sql`i.id, ${targetId} AS target, coalesce(a.name,m.name) AS name,
    CASE WHEN i."agentId" IS NULL THEN 'model' ELSE 'agent' END AS kind,
    i.protocol::text, i.status, i."taskState", i."errorCode", i."latencyMs", i.streaming,
    i."billedUsd"::text, i."createdAt", ${outcome} AS outcome, s.state::text AS settlement,
    u."inputTokens", u."outputTokens",
    CASE WHEN x.id IS NOT NULL THEN 'x402' ELSE coalesce(i.collector, 'platform') END AS collector`;

export async function listRequests(userId: string, f: Filters) {
  const rows = await prisma.$queryRaw<Array<Omit<RequestRow, "createdAt"> & { createdAt: Date }>>`
    SELECT ${selectLog} ${sources}
    WHERE ${where(userId, f)}
    ${f.cursor ? Prisma.sql`AND (i."createdAt",i.id)<(${f.cursor.at.toISOString()}::timestamp,${f.cursor.id})` : Prisma.empty}
    ORDER BY i."createdAt" DESC, i.id DESC LIMIT ${f.limit + 1}`;
  const items = rows.slice(0, f.limit);
  const last = items[items.length - 1];
  const next =
    rows.length > f.limit ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString("base64url") : null;
  return { items, next };
}

export type RequestDetail = RequestRow & {
  source: string;
  quotedUsd: string | null;
  priceRef: string | null;
  finishedAt: string | null;
  prefix: string | null;
  firstByteMs: number | null;
  region: string | null;
  reason: string | null;
  inputUsd: string | null;
  outputUsd: string | null;
  ledger: { id: string; amountUsd: string; createdAt: string }[];
};

export async function requestDetail(userId: string, requestId: string) {
  if (!id.safeParse(requestId).success) return null;
  const [row] = await prisma.$queryRaw<Omit<RequestDetail, "ledger">[]>`
    SELECT ${selectLog}, i.source, i."quotedUsd"::text, i."priceRef", i."finishedAt", k.prefix,
      r."firstByteMs", r."errorCode" AS reason, p.region,v."inputUsd"::text,v."outputUsd"::text
    ${sources}
    LEFT JOIN "ApiKey" k ON k.id=i."apiKeyId" AND k."userId"=i."userId"
    LEFT JOIN "RouteAttempt" r ON r."invocationId"=i.id AND r.sequence=1
    LEFT JOIN "ProviderRoute" p ON p.id=r."routeId"
    LEFT JOIN "PriceRevision" v ON v.id=s."revisionId"
    WHERE i.id=${requestId} AND i."userId"=${userId} LIMIT 1`;
  if (!row) return null;
  const ledger = await prisma.ledgerEntry.findMany({
    where: { userId, invocationId: requestId },
    select: { id: true, amountUsd: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  return { ...row, ledger: ledger.map((e) => ({ ...e, amountUsd: e.amountUsd.toFixed(6) })) };
}

const empty = {
  requests: 0,
  executed: 0,
  completed: 0,
  pending: 0,
  failed: 0,
  billedUsd: "0.000000",
  inputTokens: null as number | null,
  outputTokens: null as number | null,
};
type Metrics = typeof empty;
export type UsageReport = {
  from: string;
  until: string;
  hasCompletedCall: boolean;
  totals: Metrics;
  days: (Metrics & { date: string })[];
  targets: (Metrics & { target: string; name: string; kind: "model" | "agent" })[];
};

export async function usageReport(userId: string, f: Filters): Promise<UsageReport> {
  type Group = Metrics & { date: Date | null; target: string | null; name: string; kind: "model" | "agent" };
  const [rows, [history]] = await Promise.all([
    prisma.$queryRaw<Group[]>`
      WITH calls AS (
        SELECT date_trunc('day',i."createdAt") AS date, ${targetId} AS target,
          coalesce(a.name,m.name) AS name,
          CASE WHEN i."modelId" IS NULL THEN 'agent' ELSE 'model' END AS kind,
          ${outcome} AS outcome, s.state, i."unitsBilled", u."inputTokens",u."outputTokens",
          CASE WHEN x.id IS NULL THEN i."billedUsd" END AS debit
        ${sources} WHERE ${where(userId, f)}
      )
      SELECT date,target,name,kind,count(*)::int AS requests,
        (count(*) FILTER (WHERE state IS DISTINCT FROM 'DECLINED' AND "unitsBilled" IS DISTINCT FROM 0))::int AS executed,
        (count(*) FILTER (WHERE outcome='completed'))::int AS completed,
        (count(*) FILTER (WHERE outcome='pending'))::int AS pending,
        (count(*) FILTER (WHERE outcome='failed'))::int AS failed,
        sum("inputTokens")::float8 AS "inputTokens", sum("outputTokens")::float8 AS "outputTokens",
        coalesce(sum(debit),0)::numeric(24,6)::text AS "billedUsd"
      FROM calls GROUP BY GROUPING SETS ((), (date), (target,name,kind))
      ORDER BY requests DESC,target`,
    prisma.$queryRaw<{ completed: boolean }[]>`SELECT EXISTS(
      SELECT 1 FROM "Invocation" i WHERE i."userId"=${userId} AND (${outcome})='completed'
    ) AS completed`,
  ]);
  const dates = new Map<string, Metrics>();
  const targets: UsageReport["targets"] = [];
  let totals = empty;
  for (const { date, target, name, kind, ...metrics } of rows) {
    if (date) dates.set(date.toISOString().slice(0, 10), metrics);
    else if (target) targets.push({ ...metrics, target, name, kind });
    else totals = metrics;
  }
  const days = Array.from({ length: f.days }, (_, i) => {
    const date = new Date(f.from.getTime() + i * day).toISOString().slice(0, 10);
    return { date, ...(dates.get(date) ?? empty) };
  });
  return {
    from: f.from.toISOString(),
    until: f.until.toISOString(),
    hasCompletedCall: history.completed,
    totals,
    days,
    targets,
  };
}
