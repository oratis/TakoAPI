import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { privateJson } from "@/lib/gateway/access";
import { readFilters, listRequests } from "@/lib/gateway/records";

export async function GET(req: NextRequest) {
  const userId = (await auth())?.user?.id;
  if (!userId) return privateJson({ error: "Sign in first" }, 401);
  const filters = readFilters(req.nextUrl.searchParams);
  if (!filters) return privateJson({ error: "Invalid filters. Use a UTC interval of 1 to 92 days." }, 400);
  return privateJson(await listRequests(userId, filters));
}
