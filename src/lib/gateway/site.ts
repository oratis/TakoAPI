import { cache } from "react";
import { auth } from "@/lib/auth";
import { getTranslations } from "next-intl/server";
import { localizedAlternates } from "@/lib/seo";
import { getInventory } from "./catalog";

export type SiteProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
export const inventoryForViewer = cache(async () => {
  const viewer = process.env.TAKO_MODELS === "pilot" ? (await auth())?.user?.id : undefined;
  return getInventory(viewer);
});

export function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}
export function siteMetadata(section: "catalog" | "pricing" | "playground" | "community") {
  return async ({ params }: Pick<SiteProps, "params">) => {
    const { locale } = await params;
    const t = await getTranslations({ locale, namespace: "Gateway" });
    return {
      title: t(section),
      description: t(section === "pricing" ? "costAnswer" : section === "playground" ? "subtitle" : "runAnswer"),
      alternates: localizedAlternates(locale, "/" + section),
    };
  };
}
