import { getTranslations, setRequestLocale } from "next-intl/server";
import { getPathname, Link } from "@/i18n/navigation";
import { redirect } from "next/navigation";
import { communityDestination } from "@/lib/gateway/target";
import { CommunityGrid } from "@/components/gateway/community";
import { Intro, SectionTitle } from "@/components/gateway/common";
import { getHomeData } from "@/lib/catalog";
import { siteMetadata, type SiteProps } from "@/lib/gateway/site";
import SiteSearch from "@/components/ui/SiteSearch";
import CodeTabs from "@/components/ui/CodeTabs";
import { discoverySamples } from "@/lib/samples";
import CategoryBadge from "@/components/ui/CategoryBadge";
import { CopyButton } from "@/components/gateway/copy";
import { SkillShelf } from "@/components/gateway/skills";

export const dynamic = "force-dynamic";
export const generateMetadata = siteMetadata("community");
export default async function Community({ params, searchParams }: SiteProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { scope, q } = await searchParams;
  if (typeof scope === "string" && typeof q === "string") {
    const href = communityDestination(scope, q);
    if (href) redirect(getPathname({ locale, href }));
  }
  const [t, h, f, home, data] = await Promise.all([
    getTranslations("Gateway"),
    getTranslations("Header"),
    getTranslations("Footer"),
    getTranslations("Home"),
    getHomeData().catch(() => null),
  ]);
  const labels = {
    discover: "quickstartTabDiscover",
    call: "quickstartTabCall",
    fromAgent: "quickstartTabFromAgent",
  } as const;
  const install = "curl -fsSL takoapi.com/install.sh | sh";
  return (
    <div className="gw">
      <div className="wrap page">
        <Intro title={t("community")} body={t("runAnswer")} />
        <div className="community-search">
          <SiteSearch variant="hero" />
        </div>
        <CommunityGrid />
        <div className="actions mt-6">
          <Link href="/blog" className="btn">
            {f("blog")}
          </Link>
          <Link href="/badge" className="btn">
            {f("badge")}
          </Link>
          <Link href="/bookmarks" className="btn">
            {h("myBookmarks")}
          </Link>
        </div>
        {data && (
          <section className="chunk">
            <SectionTitle
              title={home("skillsTitle")}
              body={home("skillsSubtitle", { count: data.totalSkills })}
              href="/skills"
              label={home("browseAll")}
            />
            <SkillShelf top={data.topSkills} latest={data.latestSkills} />
            <div className="actions mt-5">
              {data.categories.slice(0, 12).map((cat) => (
                <CategoryBadge category={cat} key={cat.id} />
              ))}
            </div>
          </section>
        )}
        <section className="chunk two">
          <div>
            <SectionTitle
              title={home("installTitle")}
              body={home("installDescription")}
              href="/install"
              label={home("installCta")}
            />
            <div className="address" dir="ltr">
              <code>{install}</code>
              <CopyButton value={install} />
            </div>
          </div>
          <div>
            <CodeTabs samples={discoverySamples((k) => home(labels[k]))} />
          </div>
        </section>
      </div>
    </div>
  );
}
