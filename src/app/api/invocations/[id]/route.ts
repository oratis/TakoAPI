import { auth } from "@/lib/auth";
import { privateJson } from "@/lib/gateway/access";
import { requestDetail } from "@/lib/gateway/records";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) return privateJson({ error: "Sign in first" }, 401);
  const record = await requestDetail(userId, (await params).id);
  return record ? privateJson(record) : privateJson({ error: "Not found" }, 404);
}
