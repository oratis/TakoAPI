import { Suspense } from "react";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { Activity, KeyRound } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { JsonLd } from "@/components/JsonLd";
import { ActivationLink } from "@/components/dashboard/activation-link";
import { CommunityGrid } from "@/components/gateway/community";
import { OpenClaw } from "@/components/gateway/openclaw";
import { CopyButton } from "@/components/gateway/copy";
import { Diagram } from "@/components/gateway/diagram";
import { Arrow, Empty, PriceTable, SectionTitle, TargetCard } from "@/components/gateway/common";
import { SITE_NAME, SITE_URL } from "@/lib/seo";
import { inventoryForViewer, type SiteProps } from "@/lib/gateway/site";
import { playgroundEnabled } from "@/lib/gateway/registry";
import { free, forTarget } from "@/lib/gateway/target";
import LegacyHome from "@/components/gateway/legacy-home";

export const dynamic = "force-dynamic";
export default async function Home({ params }: Pick<SiteProps, "params">) {
  const { locale } = await params;
  setRequestLocale(locale);
  if (process.env.TAKO_GATEWAY_HOME === "legacy") return <LegacyHome params={params} />;
  const [t, h, d, { targets, partial }] = await Promise.all([
    getTranslations("Gateway"),
    getTranslations("Header"),
    getTranslations("Dashboard"),
    inventoryForViewer(),
  ]);
  const models = targets.filter((x) => x.kind === "model"),
    agents = targets.filter((x) => x.kind === "agent");
  const play = playgroundEnabled();
  const trial =
    agents.find((x) => x.runnable && free(x) && x.id === "agentsearch") ??
    agents.find((x) => x.runnable && free(x)) ??
    (play ? models.find(free) : undefined);
  const featured = [
    ...models.filter((x) => x !== trial).slice(0, agents.length || trial ? 2 : 3),
    ...(trial ? [trial] : []),
    ...agents.filter((x) => x !== trial),
  ].slice(0, 3);
  const prices = (models.length ? models : agents).slice(0, 3);
  const base = SITE_URL + "/v1";
  const destination =
    trial?.kind === "model"
      ? forTarget("/playground", trial.id)
      : trial
        ? "/dashboard#first-call"
        : "/dashboard?tab=keys";
  return (
    <div className="gw">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "WebSite",
            name: SITE_NAME,
            url: SITE_URL,
            potentialAction: {
              "@type": "SearchAction",
              target: { "@type": "EntryPoint", urlTemplate: `${SITE_URL}/catalog?q={search_term_string}` },
              "query-input": "required name=search_term_string",
            },
          },
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            name: SITE_NAME,
            url: SITE_URL,
            logo: SITE_URL + "/icon.svg",
          },
        ]}
      />
      <section className="hero">
        <div className="over" dir="ltr">
          <span /> TAKOAPI &nbsp; / &nbsp; AI GATEWAY
        </div>
        <h1>{t.rich(models.length ? "heroModels" : "hero", { accent: (chunks) => <span>{chunks}</span> })}</h1>
        <p>{t(models.length ? "subtitleModels" : "subtitle")}</p>
        <div className="address" dir="ltr">
          <code>{base}</code>
          <CopyButton value={base} />
        </div>
        <div className="actions">
          <ActivationLink source="home" destination={destination} className="btn black">
            {trial ? <Activity className="ico" size={18} /> : <KeyRound className="ico" size={17} />}
            {trial ? d("tryFree") : h("getApiKey")}
          </ActivationLink>
          <Link href="/catalog" className="btn">
            {t("browse")} <Arrow />
          </Link>
        </div>
        <div className="guide">
          {trial ? (
            <ActivationLink className="link" source="home" destination="/dashboard?tab=keys">
              {h("getApiKey")}
            </ActivationLink>
          ) : (
            <Link href="/docs#quickstart">{d("quickstart")}</Link>
          )}
          　·　
          <Link href="/install">
            {t("connect")} <Arrow />
          </Link>
        </div>
      </section>
      <div className="wrap">
        {partial && !!featured.length && <p role="alert">{t("partial")}</p>}
        {featured.length ? (
          <>
            <Diagram items={featured} play={play} />
            <section className="chunk">
              <SectionTitle title={t("choose")} label={t("catalog")} href="/catalog" />
              <div className="cards">
                {featured.map((item) => (
                  <TargetCard key={item.id} item={item} />
                ))}
              </div>
            </section>
            <section className="chunk">
              <SectionTitle
                title={t("compare")}
                body={models.length ? t("million") : t("perCallHint")}
                href={forTarget("/pricing", prices[0].id)}
                label={t("estimate")}
              />
              <PriceTable items={prices} play={play} />
            </section>
          </>
        ) : (
          <Empty partial={partial} />
        )}
        <section className="chunk">
          <SectionTitle title={t("community")} href="/community" label={h("search")} />
          <Suspense fallback={<div className="gateway-skeleton" aria-busy="true" />}>
            <CommunityGrid />
          </Suspense>
          <Suspense>
            <OpenClaw compact />
          </Suspense>
        </section>
        <section className="chunk faq">
          <SectionTitle title={t("faq")} />
          <div>
            {(["slug", "run", "cost"] as const).map((key) => (
              <details key={key}>
                <summary>{t(`${key}Question`)}</summary>
                <p>{t(`${key}Answer`)}</p>
              </details>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
