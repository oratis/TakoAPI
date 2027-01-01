"use client";

import { useTranslations } from "next-intl";
import { trackActivation } from "@/lib/activation-events";
import { apiKeyHref } from "@/lib/callback-url";
import { Link, usePathname } from "@/i18n/navigation";

// Shared "please sign in" placeholder for gated pages. The link carries the page
// the visitor was on, so signing in returns them here instead of the home page.
export function SignInPrompt({
  title,
  description,
  backTo,
}: {
  title: string;
  description: string;
  backTo?: string;
}) {
  const t = useTranslations("Auth");
  const pathname = usePathname();
  const dashboard = pathname === "/dashboard";
  const button = "inline-flex px-6 py-2.5 rounded-full text-sm font-medium";
  const primary = "bg-purple-600 text-white hover:bg-purple-700";
  return (
    <div className="max-w-lg mx-auto px-4 py-20 text-center">
      <h1 className="text-2xl font-bold mb-2">{title}</h1>
      <p className="text-gray-600 mb-6">{description}</p>
      <div className="flex flex-wrap justify-center gap-3">
        {dashboard && (
          <Link
            href={apiKeyHref("unauthenticated")}
            onClick={() => trackActivation("activation_cta", "dashboard")}
            className={`${button} ${primary}`}
          >
            {t("createAccount")}
          </Link>
        )}
        <Link
          href={{ pathname: "/auth/signin", query: { callbackUrl: backTo ?? pathname } }}
          className={`${button} ${dashboard ? "border border-gray-300 text-gray-700 hover:bg-gray-50" : primary}`}
        >
          {t("signIn")}
        </Link>
      </div>
    </div>
  );
}
