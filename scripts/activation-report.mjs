/**
 * Read-only developer activation report. Set DATABASE_URL for the target Postgres DB.
 * Keep the launch date fixed for the five-developer goal, changing only the end.
 *
 *   node scripts/activation-report.mjs 2026-12-29T16:00:00Z "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
 *
 * One count per account. OAuth links reflect the current snapshot (Account has no
 * createdAt). A verification signal alone cannot establish a distinct human.
 */
import { PrismaClient } from "@prisma/client";

const usage = "Usage: node scripts/activation-report.mjs FROM_UTC UNTIL_UTC\n" +
  "Use ISO UTC timestamps, e.g. 2026-12-29T16:00:00Z 2027-01-05T16:00:00Z. The end is exclusive.";

function utc(value) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return null;
  // Reject normalized dates such as February 30 rather than shifting the reporting window.
  const canonical = match[1] + "." + (match[2] ?? "").padEnd(3, "0") + "Z";
  const date = new Date(canonical);
  return Number.isFinite(date.valueOf()) && date.toISOString() === canonical ? canonical : null;
}

async function report(from, until) {
  const prisma = new PrismaClient();
  try {
    // Bind normalized UTC strings as timestamps, matching Prisma's timestamp(3)
    // columns even when the server's local time zone differs.
    const [row] = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return tx.$queryRaw`
        WITH bounds AS (
          SELECT ${from}::timestamp AS start_at, ${until}::timestamp AS end_at
        ), people AS (
          SELECT u.id, u."createdAt" AS registered,
                 (u."emailVerified" < b.end_at OR EXISTS (
                   SELECT 1 FROM "Account" a
                   WHERE a."userId" = u.id AND a.provider IN ('google', 'apple')
                 )) AS has_signal
          FROM "User" u CROSS JOIN bounds b
          WHERE u.role = 'user' AND u."createdAt" < b.end_at
            AND lower(coalesce(u.provider, '')) <> 'openclaw'
            AND trim(coalesce(u.name, '')) NOT ILIKE 'TakoAPI QA%'
            AND trim(coalesce(u.email, '')) !~* '(@|[.])(resend[.]dev|example[.](com|org|net)|example|invalid|test|localhost)$'
        ), activity AS (
          -- Keep all eligible keys (including inactive historical keys). Count
          -- genuine attempts only. Rejected admissions never reached a route.
          SELECT p.id, p.registered, p.has_signal, k."createdAt" AS issued,
                 i.id AS request, i."createdAt" AS attempted, i."agentId",
                 i.source, i."taskState",
                 CASE WHEN i.status BETWEEN 200 AND 299 AND i.status <> 202
                        AND i."errorCode" IS NULL
                        AND (i."taskState" IS NULL OR
                             lower(trim(i."taskState")) IN ('completed','task_state_completed'))
                        AND coalesce(i."finishedAt",i."createdAt") < b.end_at
                      THEN coalesce(i."finishedAt",i."createdAt") END AS completed,
                 CASE WHEN i.collector IN ('x402','upstream') THEN 'external'
                      WHEN i."billedUsd" > 0 THEN 'paid'
                      WHEN i."modelId" IS NOT NULL AND i."billedUsd" IS NULL THEN 'unverified'
                      ELSE 'free' END AS charge
          FROM people p CROSS JOIN bounds b
          LEFT JOIN "ApiKey" k ON k."userId" = p.id
            AND k."createdAt" >= p.registered AND k."createdAt" < b.end_at
            AND (k."revokedAt" IS NULL OR k."revokedAt">k."createdAt")
          LEFT JOIN "Invocation" i ON i."apiKeyId" = k.id AND i."userId" = p.id
            AND i."createdAt" >= k."createdAt" AND i."createdAt" < b.end_at
            AND (k."revokedAt" IS NULL OR i."createdAt" < k."revokedAt")
            AND i.source IN ('api','playground') AND i."unitsBilled" IS DISTINCT FROM 0
            AND NOT EXISTS (SELECT 1 FROM "Settlement" s WHERE s."invocationId"=i.id AND s.state='DECLINED')
        ), first_call AS (
          SELECT DISTINCT ON (id) id, completed AS first_success, charge, source
          FROM activity WHERE completed IS NOT NULL ORDER BY id,completed,request
        ), per_user AS (
          SELECT id, registered, has_signal, min(issued) AS first_key, max(issued)>=start_at AS created_key,
                 max(attempted)>=start_at AS metered,
                 min(completed) FILTER (WHERE "agentId" IS NOT NULL) AS first_agent,
                 bool_or(attempted >= start_at AND lower(trim("taskState")) IN
                   ('submitted','working','task_state_submitted','task_state_working')) AS accepted
          FROM activity CROSS JOIN bounds GROUP BY id, registered, has_signal,start_at
        ), cohort AS (
          SELECT u.*,f.first_success,f.charge,f.source,b.start_at,
                 u.first_key>=b.start_at AND u.first_key+interval '24 hours'
                   <=least(b.end_at, now() AT TIME ZONE 'UTC') AS mature,
                 f.first_success>=u.first_key AND f.first_success<u.first_key+interval '24 hours' AS within_day
          FROM per_user u LEFT JOIN first_call f USING(id) CROSS JOIN bounds b
        )
        SELECT count(*) FILTER (WHERE registered >= start_at)::int AS registrations,
               count(*) FILTER (WHERE registered >= start_at AND created_key)::int AS new_keys,
               count(*) FILTER (WHERE registered >= start_at AND metered)::int AS new_metered,
               count(*) FILTER (WHERE registered >= start_at AND first_success >= start_at)::int AS new_first,
               count(*) FILTER (WHERE created_key)::int AS key_creators,
               count(*) FILTER (WHERE metered)::int AS callers,
               count(*) FILTER (WHERE first_success >= start_at)::int AS first_calls,
               count(*) FILTER (WHERE first_success >= start_at AND has_signal)::int AS with_signal,
               count(*) FILTER (WHERE first_agent >= start_at)::int AS first_agent,
               count(*) FILTER (WHERE accepted)::int AS accepted,
               count(*) FILTER (WHERE mature)::int AS mature,
               count(*) FILTER (WHERE mature AND within_day)::int AS converted,
               count(*) FILTER (WHERE mature AND within_day AND source='playground')::int AS interactive,
               count(*) FILTER (WHERE mature AND within_day AND charge='paid')::int AS paid,
               count(*) FILTER (WHERE mature AND within_day AND charge='free')::int AS free,
               count(*) FILTER (WHERE mature AND within_day AND charge='external')::int AS external,
               count(*) FILTER (WHERE mature AND within_day AND charge='unverified')::int AS unverified
        FROM cohort
      `;
    }, { timeout: 20000 });

    const target = 5;
    console.log(JSON.stringify({
      fromInclusive: from, untilExclusive: until,
      unit: "Distinct eligible user accounts. Metered attempts exclude pre-gateway rejections.",
      signupCohort: {
        registrations: row.registrations, createdGatewayKey: row.new_keys,
        meteredAttempt: row.new_metered, firstCompletedCall: row.new_first,
      },
      allAccountsInWindow: {
        createdGatewayKey: row.key_creators, meteredAttempt: row.callers,
        firstCompletedCall: row.first_calls, firstCompletedByExistingAccount: row.first_calls - row.new_first,
      },
      legacyAgentFirstCompleted: row.first_agent,
      accountsWithAcceptedTasks: row.accepted,
      firstGatewayKey24h: {
        eligibleAfter24h: row.mature, completed: row.converted,
        rate: row.mature ? row.converted / row.mature : null,
        firstCompletion: { free: row.free, paid: row.paid, external: row.external, unverified: row.unverified },
        playground: row.interactive, api: row.converted - row.interactive,
      },
      activationCandidates: {
        target, accounts: row.first_calls, withVerificationSignal: row.with_signal,
        remainingToCandidateTarget: Math.max(0, target - row.first_calls),
        remainingToSignalTarget: Math.max(0, target - row.with_signal),
        review: "Candidates only. Verify external human developers independently before reporting activation.",
      },
    }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

const args = process.argv.slice(2);
const [from, until] = args.map(utc);
if (args.length === 1 && args[0] === "--help") {
  console.log(usage);
} else if (args.length !== 2 || !from || !until || from >= until) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    await report(from, until);
  } catch {
    // Database errors can include connection details. Keep CLI output aggregate-only.
    console.error("Activation report failed. Check DATABASE_URL, read permissions and schema.");
    process.exitCode = 1;
  }
}
