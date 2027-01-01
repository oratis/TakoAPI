import { getTranslations } from "next-intl/server";
import { Bot, Boxes, GitFork, Layers, LayoutGrid, Terminal } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { getHomeData } from "@/lib/catalog";
import { scenarioCoverage } from "@/lib/gateway/catalog";
import { findScenario } from "@/lib/scenarios";
import { Arrow } from "./common";

export async function CommunityGrid() {
  const t = await getTranslations("Gateway"),
    h = await getTranslations("Header"),
    home = await getTranslations("Home");
  const sc = await getTranslations("Scenarios"),
    skill = await getTranslations("Submit"),
    f = await getTranslations("Footer");
  const [data, coverage] = await Promise.all([
    getHomeData().catch(() => null),
    scenarioCoverage().catch(() => null),
  ]);
  const scenario = await getTranslations("ScenarioPage");
  const scenarios = Object.entries(data?.scenarioCounts ?? {})
    .filter(([key]) => !!findScenario(key))
    .sort((a, b) => b[1] - a[1]);
  const groups: {
    href: string;
    title: string;
    Icon: typeof Bot;
    count?: number;
    note?: string;
    links: string[][];
  }[] = [
    {
      href: "/agents?kind=HOSTED",
      title: t("agent"),
      Icon: Bot,
      count: data?.totalAgents,
      note: coverage ? home("callableNow", { count: coverage.total }) : undefined,
      links: (data?.agents ?? []).slice(0, 3).map((a) => ["/agents/" + a.slug, a.name]),
    },
    {
      href: "/agents?kind=PROJECT",
      title: home("popularProjects"),
      Icon: GitFork,
      count: data?.totalProjects,
      note: (await getTranslations("Components"))("agentSelfHost"),
      links: (data?.projects ?? [])
        .slice(0, 3)
        .map((a) => ["/agents/" + a.slug, `${a.name}${a.stars != null ? ` · ★ ${a.stars}` : ""}`]),
    },
    {
      href: "/skills",
      title: h("skills"),
      Icon: Layers,
      count: data?.totalSkills,
      note: t("local"),
      links: [
        ...(data?.topSkills ?? []).slice(0, 2).map((s) => ["/skills/" + s.slug, s.name]),
        ["/trending", (await getTranslations("Trending"))("title")],
      ],
    },
    {
      href: "/scenarios",
      title: f("scenarios"),
      Icon: LayoutGrid,
      count: scenarios.length,
      links: scenarios
        .slice(0, 3)
        .map(([slug, count]) => ["/scenarios/" + slug, sc(slug) + " · " + scenario("resources", { count })]),
    },
    {
      href: "/submit-agent",
      title: t("publish"),
      Icon: Boxes,
      links: [
        ["/submit-agent", h("publishAgent")],
        ["/submit", skill("submitSkill")],
        ["/profile", h("myListings")],
      ],
    },
    {
      href: "/install",
      title: t("tools"),
      Icon: Terminal,
      links: [
        ["/docs", h("docs")],
        ["/docs#mcp", "MCP"],
        ["/install", home("installPlatforms")],
      ],
    },
  ];
  return (
    <>
      {!data && <p role="alert">{t("partial")}</p>}
      <div className="cards resources">
        {groups.map(({ Icon, title, count, note, href, links }) => (
          <article className="card" key={href} id={href === "/submit-agent" ? "publish" : undefined}>
            <div className="line w-full">
              <Icon size={25} className="text-violet-700" />
              {count !== undefined && <small>{count.toLocaleString("en")}</small>}
            </div>
            <h3>
              <Link href={href}>{title}</Link> {note && <small>{note}</small>}
            </h3>
            <div className="community-links">
              {links.map(([path, label]) => (
                <Link key={path} href={path} title={label}>
                  {label}
                </Link>
              ))}
            </div>
            <Link href={href}>
              <b>
                {home("browseAll")} <Arrow />
              </b>
            </Link>
          </article>
        ))}
      </div>
    </>
  );
}
