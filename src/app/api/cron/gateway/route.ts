import { NextRequest } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { privateJson } from "@/lib/gateway/access";
import { pruneGatewayMetadata, sweepSettlements } from "@/lib/gateway/settlement";

export async function POST(req: NextRequest) {
  if (!isAuthorizedCron(req)) return privateJson({ error: "Unauthorized" }, 401);
  const released = await sweepSettlements();
  return privateJson({ released, pruned: await pruneGatewayMetadata() });
}
