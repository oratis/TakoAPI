import { NextRequest } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { privateJson } from "@/lib/gateway/access";
import { sweepSettlements } from "@/lib/gateway/settlement";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest) {
  if (!isAuthorizedCron(req)) return privateJson({ error: "Unauthorized" }, 401);
  const released = await sweepSettlements();
  const before = new Date(Date.now() - 90 * 86_400_000);
  // Keep ledger links and dedupe tombstones, discard vendor request IDs
  // and payload digests after the operations retention period.
  const attempts = await prisma.routeAttempt.updateMany({
    where: { createdAt: { lt: before }, upstreamRef: { not: null } },
    data: { upstreamRef: null },
  });
  const requests = await prisma.invocation.updateMany({
    where: { createdAt: { lt: before }, fingerprint: { not: null } },
    data: { fingerprint: null },
  });
  return privateJson({ released, pruned: attempts.count + requests.count });
}
