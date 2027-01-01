import { Suspense } from "react";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { availableModels, playgroundEnabled } from "@/lib/gateway/registry";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Workspace } from "@/components/dashboard/workspace";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  return { title: (await getTranslations("Dashboard"))("title"), robots: { index: false, follow: false } };
}
export default async function DashboardPage({ params }: { params: Promise<{ locale: string }> }) {
  setRequestLocale((await params).locale);
  const userId = (await auth())?.user?.id;
  const hasModels =
    !!userId &&
    ((await availableModels(userId).catch(() => [])).length > 0 ||
      !!(await prisma.invocation
        .findFirst({ where: { userId, modelId: { not: null } }, select: { id: true } })
        .catch(() => null)));
  return (
    <Suspense fallback={<div className="gateway-skeleton" aria-busy="true" />}>
      <Workspace play={playgroundEnabled()} hasModels={hasModels} />
    </Suspense>
  );
}
