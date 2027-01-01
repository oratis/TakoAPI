import { NextRequest } from "next/server";
import { withAdmin } from "@/lib/admin";
import { managementView } from "@/lib/gateway/manage";
import { readJson } from "@/lib/gateway/adapter";
import { privateJson, sameOrigin } from "@/lib/gateway/access";
import { publicationSchema, publish } from "@/lib/gateway/publish";

const path = "/api/admin/gateway/models";
export async function GET(req: NextRequest) {
  return withAdmin(
    req,
    path,
    async () => {
      return privateJson(await managementView());
    },
    { recheckRole: true }
  );
}

export async function POST(req: NextRequest) {
  return withAdmin(
    req,
    path,
    async (admin) => {
      if (!sameOrigin(req)) return privateJson({ error: "Invalid origin" }, 403);
      const parsed = publicationSchema.safeParse(
        req.body ? await readJson(req.body, 16_384).catch(() => null) : null
      );
      if (!parsed.success)
        return privateJson({ error: "Invalid publication", field: parsed.error.issues[0].path.join(".") }, 400);
      const { status, ...result } = await publish(parsed.data, admin.id);
      return privateJson(result, status);
    },
    { recheckRole: true }
  );
}
