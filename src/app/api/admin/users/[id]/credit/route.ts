import { NextRequest, NextResponse } from "next/server";
import { withAdmin } from "@/lib/admin";
import { conflict, notFound, parseJson } from "@/lib/api";
import { adjustCredit } from "@/lib/creditAdjustment";
import { NO_STORE_HEADERS } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { adminCreditAdjustSchema } from "@/lib/schemas";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return withAdmin(req, "/api/admin/users/[id]/credit", async (admin) => {
    const { id } = await params;
    const parsed = await parseJson(req, adminCreditAdjustSchema);
    if (!parsed.ok) return parsed.response;

    const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!existing) return notFound();

    const result = await adjustCredit({ ...parsed.data, adminId: admin.id, userId: id });
    if (result.status === "insufficient") {
      return conflict("The user does not have that much unreserved credit");
    }
    if (result.status === "mismatch") {
      return conflict("This request id was already used for a different adjustment");
    }
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  }, { recheckRole: true });
}
