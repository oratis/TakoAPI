import { NextRequest, NextResponse } from "next/server";
import { communitySuggestions, getInventory } from "@/lib/gateway/catalog";
import { auth } from "@/lib/auth";
import { filterTargets, validSearch } from "@/lib/gateway/target";
import { clampPagination } from "@/lib/pagination";
import { PUBLIC_CACHE_HEADERS, NO_STORE_HEADERS } from "@/lib/http";
import { badRequest } from "@/lib/api";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  if (!validSearch(params.get("q") ?? "")) return badRequest("Use a short, public search term.");
  const { page, limit, skip } = clampPagination(params);
  const pilot = process.env.TAKO_MODELS === "pilot";
  const query = params.get("q")?.trim();
  const [inventory, resources] = await Promise.all([
    getInventory(pilot ? (await auth())?.user?.id : undefined),
    query && params.get("include") === "community" ? communitySuggestions(query) : null,
  ]);
  const { targets } = inventory;
  const partial = inventory.partial || !!resources?.partial;
  const items = filterTargets(targets, params);
  const total = items.length;
  return NextResponse.json(
    {
      items: items.slice(skip, skip + limit),
      ...(resources && { projects: resources.projects, skills: resources.skills }),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      partial,
    },
    {
      status:
        inventory.partial && !targets.length && !resources?.projects.length && !resources?.skills.length
          ? 503
          : 200,
      headers:
        pilot || partial || resources || targets.some((t) => t.kind === "model")
          ? NO_STORE_HEADERS
          : PUBLIC_CACHE_HEADERS,
    }
  );
}
