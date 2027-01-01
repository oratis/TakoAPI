import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { AGENT_CARD_SELECT, SKILL_CARD_SELECT } from "@/lib/catalog";
import type { SiteProps } from "@/lib/gateway/site";
import { Link } from "@/i18n/navigation";
import AgentCard from "@/components/ui/AgentCard";
import SkillCard from "@/components/ui/SkillCard";
import { SignInPrompt } from "@/components/SignInPrompt";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: Pick<SiteProps, "params">) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Bookmarks" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

// Read only the signed-in owner's approved listings. Counts use the same
// predicate as the selected cards, including after moderation changes.
export default async function BookmarksPage({ params, searchParams }: SiteProps) {
  setRequestLocale((await params).locale);
  const skills = (await searchParams).tab === "skills";
  const [t, profile, footer, session] = await Promise.all([
    getTranslations("Bookmarks"),
    getTranslations("Profile"),
    getTranslations("Footer"),
    auth(),
  ]);
  const userId = session?.user?.id;
  if (!userId) {
    return (
      <SignInPrompt
        title={t("title")}
        description={t("signInPrompt")}
        backTo={skills ? "/bookmarks?tab=skills" : "/bookmarks"}
      />
    );
  }
  const savedAgents = { userId, agent: { status: "APPROVED" as const } };
  const savedSkills = { userId, Skill: { status: "APPROVED" as const } };
  const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const [agents, entries, otherCount] = await Promise.all([
    skills
      ? []
      : prisma.agentBookmark.findMany({
          where: savedAgents,
          orderBy,
          select: { agent: { select: AGENT_CARD_SELECT } },
        }),
    skills
      ? prisma.bookmark.findMany({
          where: savedSkills,
          orderBy,
          select: { Skill: { select: SKILL_CARD_SELECT } },
        })
      : [],
    skills ? prisma.agentBookmark.count({ where: savedAgents }) : prisma.bookmark.count({ where: savedSkills }),
  ]);
  const sections = [
    {
      href: "/bookmarks",
      name: profile("tabAgents"),
      count: skills ? otherCount : agents.length,
      active: !skills,
    },
    {
      href: "/bookmarks?tab=skills",
      name: profile("tabSkills"),
      count: skills ? entries.length : otherCount,
      active: skills,
    },
  ];
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <h1 className="text-2xl font-bold mb-1">{t("title")}</h1>
      <p className="text-sm text-gray-500 mb-5">{t("subtitle")}</p>
      <nav className="flex flex-wrap gap-2 mb-6" aria-label={t("title")}>
        {sections.map(({ href, name, count, active }) => (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`rounded-full border px-4 py-2 text-sm font-medium ${
              active ? "bg-violet-700 text-white border-violet-700" : "border-gray-200 hover:border-violet-400"
            }`}
          >
            {name}
            <span className="ms-2 tabular-nums">{count}</span>
          </Link>
        ))}
      </nav>
      {agents.length + entries.length === 0 ? (
        <div className="text-center py-16 bg-gray-50 rounded-xl">
          <p className="text-gray-500">{t("empty")}</p>
          <Link href={skills ? "/skills" : "/agents"} className="text-violet-700 text-sm mt-1 inline-block">
            {skills ? footer("browseSkills") : t("browseAgents")}{" "}
            <span aria-hidden className="inline-block rtl:-scale-x-100">
              →
            </span>
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {agents.map(({ agent }) => (
            <AgentCard key={agent.slug} agent={agent} />
          ))}
          {entries.map(({ Skill: skill }) => (
            <SkillCard key={skill.id} skill={skill} />
          ))}
        </div>
      )}
    </div>
  );
}
