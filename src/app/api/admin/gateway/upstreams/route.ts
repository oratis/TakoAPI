import { NextRequest } from "next/server";
import { withAdmin } from "@/lib/admin";
import { privateJson } from "@/lib/gateway/access";
import { readRelayModels } from "@/lib/gateway/openrouter";
import { relayBindings } from "@/lib/gateway/router";

export async function GET(req: NextRequest) {
  return withAdmin(
    req,
    "/api/admin/gateway/upstreams",
    async () => {
      try {
        const bindings = relayBindings();
        const candidates = (await readRelayModels()).map((item) => ({ ...item, binding: bindings.get(item.id) }));
        candidates.sort((a, b) => Number(!!b.binding) - Number(!!a.binding) || a.id.localeCompare(b.id, "en"));
        return privateJson({ candidates });
      } catch {
        return privateJson({ error: "OpenRouter catalog unavailable" }, 503);
      }
    },
    { recheckRole: true }
  );
}
