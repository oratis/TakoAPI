import { notFound } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { prisma } from "@/lib/prisma";
import { localizedAlternates } from "@/lib/seo";
import { inventoryForViewer } from "@/lib/gateway/site";
import { playgroundEnabled, slugPattern, modelsVisible } from "@/lib/gateway/registry";
import { auth } from "@/lib/auth";
import { Empty, Mark, SectionTitle } from "@/components/gateway/common";
import { Contract, TargetActions } from "@/components/gateway/contract";

type Props = { params: Promise<{ locale: string; slug: string }> };
export const dynamic = "force-dynamic";
async function lookup(slug: string) {
  const { targets } = await inventoryForViewer();
  return targets.find((x) => x.kind === "model" && x.slug === slug);
}
export async function generateMetadata({ params }: Props) {
  const { locale, slug } = await params;
  const item = await lookup(slug);
  return !item
    ? { robots: { index: false } }
    : {
        title: item.name,
        description: item.description,
        alternates: localizedAlternates(locale, "/models/" + slug),
        robots: { index: process.env.TAKO_MODELS === "public" && locale === "en", follow: true },
      };
}
export default async function ModelDetail({ params }: Props) {
  const { slug, locale } = await params;
  setRequestLocale(locale);
  if (!slugPattern.test(slug)) notFound();
  const item = await lookup(slug);
  const t = await getTranslations("Gateway"),
    docs = await getTranslations("Docs");
  if (item?.kind !== "model") {
    // A private slug must be indistinguishable from a missing one.
    if (
      !modelsVisible(process.env.TAKO_MODELS === "pilot" ? (await auth())?.user?.id : undefined) ||
      !(await prisma.gatewayModel.findUnique({ where: { slug }, select: { id: true } }))
    )
      notFound();
    return (
      <div className="gw">
        <div className="wrap page">
          <Empty missing />
        </div>
      </div>
    );
  }
  return (
    <div className="gw">
      <div className="wrap page detail">
        <Link href="/catalog" className="back">
          ‹ {t("catalog")}
        </Link>
        <div className="intro">
          <div className="flex">
            <Mark item={item} />
            <div>
              <h1>{item.name}</h1>
              <p>
                {item.provider} · {t("model")}
              </p>
            </div>
          </div>
          <TargetActions item={item} play={playgroundEnabled()} />
        </div>
        <Contract item={item} />
        <section className="chunk">
          <SectionTitle
            title={t("pricing")}
            body={t("holdHint")}
            href="/docs#limits"
            label={docs("limitsTitle")}
          />
          <div className="facts">
            <div className="line">
              <span>{t("saved")}</span>
              <b>{item.updatedAt.slice(0, 16).replace("T", " ")} UTC</b>
            </div>
            <div className="line">
              <span>{t("expires")}</span>
              <b>{item.expiresAt.slice(0, 16).replace("T", " ")} UTC</b>
            </div>
          </div>
          <SectionTitle
            title={docs("errorsTitle")}
            body={t("error")}
            href="/docs#errors"
            label={docs("errorsTitle")}
          />
          <div className="chips">
            {[
              ["402", "insufficient"],
              ["409", "expired"],
              ["429", "limited"],
            ].map(([code, label]) => (
              <span className="tag" key={code}>
                {code} · {t(label)}
              </span>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
