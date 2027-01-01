import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { callOutcome, completedStates, pendingStates } from "@/lib/first-call";
import { prisma } from "@/lib/prisma";
import { unauthorized } from "@/lib/api";
import { NO_STORE_HEADERS } from "@/lib/http";

// Gateway usage for the signed-in developer. Returns totals, the recent call log,
// and a 14-day daily series so the dashboard can plot activity instead of showing
// only the last 15 rows (from which no trend is readable).

const DAILY_WINDOW_DAYS = 14;

// Mirror callOutcome in Postgres so totals include earlier successes even after
// they have fallen out of both the 15-row log and the 14-day chart.
const outcome = Prisma.sql`CASE
  WHEN "status" NOT BETWEEN 200 AND 299 OR "errorCode" IS NOT NULL THEN 'failed'
  WHEN lower(trim("taskState")) IN (${Prisma.join(pendingStates)}) THEN 'pending'
  WHEN "taskState" IS NULL OR lower(trim("taskState")) IN (${Prisma.join(completedStates)})
    THEN CASE WHEN "status" = 202 THEN 'pending' ELSE 'completed' END
  ELSE 'failed'
END`;

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  const userId = session.user.id;

  // (N - 1) days back, so the N generated buckets run today-13 … today. Using N
  // produced a window that started a day too early and ended yesterday, so the
  // chart never showed the calls a developer had just made — the one thing they
  // open it to check.
  const since = new Date(Date.now() - (DAILY_WINDOW_DAYS - 1) * 24 * 60 * 60 * 1000);
  since.setUTCHours(0, 0, 0, 0);

  const [[totals], recent, daily] = await Promise.all([
    prisma.$queryRaw<Array<{ calls: bigint; agents: bigint; billed: string | null; completed: bigint }>>`
      SELECT count(*) AS calls, count(DISTINCT "agentId") AS agents, sum("billedUsd") AS billed,
             count(*) FILTER (WHERE ${outcome} = 'completed') AS completed
      FROM "Invocation"
      WHERE "userId" = ${userId} AND "agentId" IS NOT NULL AND "unitsBilled" IS DISTINCT FROM 0
    `,
    prisma.invocation.findMany({
      where: {
        userId, agentId: { not: null },
        OR: [{ unitsBilled: null }, { unitsBilled: { not: 0 } }],
      },
      orderBy: { createdAt: "desc" },
      take: 15,
      include: { agent: { select: { name: true, slug: true } } },
    }),
    // Grouped in Postgres rather than pulled row-by-row: a busy key would otherwise
    // ship every invocation of the fortnight to the app just to bucket it.
    prisma.$queryRaw<Array<{ day: Date; calls: bigint; errors: bigint; billed: string | null }>>`
      SELECT date_trunc('day', "createdAt") AS day,
             count(*)                        AS calls,
             count(*) FILTER (WHERE ${outcome} = 'failed') AS errors,
             sum("billedUsd")                AS billed
      FROM "Invocation"
      WHERE "userId" = ${userId} AND "agentId" IS NOT NULL AND "unitsBilled" IS DISTINCT FROM 0
        AND "createdAt" >= ${since.toISOString()}::timestamp
      GROUP BY 1
      ORDER BY 1
    `,
  ]);

  // Fill the gaps so the client can render a fixed-width chart without date maths.
  const byDay = new Map(
    daily.map((d) => [
      d.day.toISOString().slice(0, 10),
      { calls: Number(d.calls), errors: Number(d.errors), billedUsd: d.billed ? Number(d.billed) : 0 },
    ])
  );
  const series = Array.from({ length: DAILY_WINDOW_DAYS }, (_, i) => {
    const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000);
    const key = d.toISOString().slice(0, 10);
    return { date: key, ...(byDay.get(key) ?? { calls: 0, errors: 0, billedUsd: 0 }) };
  });

  return NextResponse.json(
    {
      totalCalls: Number(totals.calls),
      hasCompletedCall: totals.completed > 0,
      agentsUsed: Number(totals.agents),
      totalSpendUsd: Number(totals.billed ?? 0),
      series,
      recent: recent.map((i) => ({
        id: i.id,
        agent: i.agent?.name ?? "—",
        slug: i.agent?.slug ?? null,
        protocol: i.protocol,
        status: i.status,
        taskState: i.taskState,
        outcome: callOutcome(i),
        latencyMs: i.latencyMs,
        billedUsd: i.billedUsd != null ? Number(i.billedUsd) : null,
        errorCode: i.errorCode,
        createdAt: i.createdAt,
      })),
    },
    { headers: NO_STORE_HEADERS }
  );
}
