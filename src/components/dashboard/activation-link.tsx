"use client";

import { ArrowRight } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { apiKeyHref } from "@/lib/callback-url";
import { trackActivation, type EntryPoint } from "@/lib/activation-events";

export function ActivationLink({ source, className, children, destination }: {
  destination?: string;
  source: EntryPoint;
  className?: string;
  children?: React.ReactNode;
}) {
  const { status } = useSession();
  const t = useTranslations("Dashboard");
  return (
    <Link href={destination ? status === "unauthenticated" ? {pathname:"/auth/signup",query:{callbackUrl:destination}} : destination : apiKeyHref(status)} onClick={() => trackActivation("activation_cta", source)}
      className={className ?? "inline-flex items-center gap-2 rounded-full bg-purple-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-purple-700"}>
      {children ?? <>{t("tryFree")} <ArrowRight className="h-4 w-4 rtl:scale-x-[-1]" aria-hidden /></>}
    </Link>
  );
}

export function PublisherTrial({ source }: { source: "project" | "profile" | "skill_submitted" | "agent_submitted" }) {
  const t = useTranslations("Dashboard");
  return (
    <aside className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-purple-200 bg-purple-50 p-4 text-start">
      <p className="min-w-0 flex-1 basis-60 text-sm text-gray-800">{t(source === "project" ? "projectTrial" : "publisherTrial")}</p>
      <ActivationLink source={source} />
    </aside>
  );
}
