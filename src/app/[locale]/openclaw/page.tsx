import { getTranslations, setRequestLocale } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { Intro } from "@/components/gateway/common";
import { OpenClaw } from "@/components/gateway/openclaw";
import type { SiteProps } from "@/lib/gateway/site";
import { localizedAlternates } from "@/lib/seo";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: Pick<SiteProps, "params">) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Gateway" });
  return {
    title: t("openclaw"),
    description: t("openclawHint"),
    alternates: localizedAlternates(locale, "/openclaw"),
  };
}

export default async function OpenClawPage({ params }: Pick<SiteProps, "params">) {
  setRequestLocale((await params).locale);
  const t = await getTranslations("Gateway"),
    h = await getTranslations("Header");
  return (
    <div className="gw">
      <div className="wrap page">
        <Intro title={t("openclaw")} body={t("openclawHint")}>
          <div className="actions">
            <Link className="btn black" href="/skills">
              {h("skills")}
            </Link>
            <Link className="btn" href="/install">
              {t("tools")}
            </Link>
          </div>
        </Intro>
        <OpenClaw />
      </div>
    </div>
  );
}
