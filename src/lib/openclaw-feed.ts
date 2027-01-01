import { unstable_cache } from "next/cache";
import { CATALOG_TAGS } from "./catalog";
import { prisma } from "./prisma";
import { SITE_URL } from "./seo";

type Entry = {
  slug: string;
  name: string;
  description: string;
  githubUrl: string | null;
  category: { name: string };
};
type Summary = { count: number; categoryCount: number; top: { name: string; count: number }[]; skills: Entry[] };

// Keep the prototype's Markdown layout. Derive every count, including
// category ranking, strictly from approved records.
function line(value: string) {
  return value
    .replace(/[|\r\n\t]+/g, " ")
    .replace(/[<>]/g, "")
    .trim();
}
export function formatOpenClaw(data: Summary, limit: 12 | 24 | 28) {
  return [
    "# TakoAPI",
    "",
    "All in One OpenClaw Skills Marketplace, for you and for your agent",
    "",
    "## Marketplace Snapshot",
    `- Total skills indexed: ${data.count}`,
    `- Categories: ${data.categoryCount}`,
    `- Source: ${SITE_URL}/skills`,
    "",
    "## Top Categories",
    ...data.top.map((c) => `- ${line(c.name)} (${c.count})`),
    "",
    "## Featured Skills",
    ...data.skills.slice(0, limit).map((s) => {
      const url =
        s.githubUrl && /^https:\/\/github\.com\/[\w./-]+$/.test(s.githubUrl)
          ? s.githubUrl
          : `${SITE_URL}/skills/${encodeURIComponent(s.slug)}`;
      return `- ${line(s.name)} | ${line(s.category.name)} | ${url} | ${line(s.description)}`;
    }),
    "",
    "## Install",
    "- CLI: clawhub install <skill-name>",
    "- OpenClaw chat: Install the OpenClaw skill from <github-url> in this workspace and summarize the available commands.",
    "",
    "## Submit",
    `- Use ${SITE_URL}/submit to send a GitHub repository URL and category for review.`,
  ].join("\n");
}

const snapshot = unstable_cache(
  async (): Promise<Summary> => {
    const [skills, groups] = await Promise.all([
      prisma.skill.findMany({
        where: { status: "APPROVED" },
        take: 28,
        orderBy: [{ featured: "desc" }, { likesCount: "desc" }, { downloads: "desc" }, { id: "asc" }],
        select: {
          slug: true,
          name: true,
          description: true,
          githubUrl: true,
          category: { select: { name: true } },
        },
      }),
      prisma.$queryRaw<{ name: string; count: number }[]>`
      SELECT c.name,count(*)::int AS count FROM "Skill" s JOIN "Category" c ON c.id=s."categoryId"
      WHERE s.status='APPROVED' GROUP BY c.name ORDER BY count DESC,c.name`,
    ]);
    return {
      skills,
      top: groups.slice(0, 8),
      categoryCount: groups.length,
      count: groups.reduce((n, c) => n + c.count, 0),
    };
  },
  ["openclaw-feed-v1"],
  { revalidate: 300, tags: [CATALOG_TAGS.skills, CATALOG_TAGS.categories] }
);

export async function openClawFeed(limit: 12 | 24 | 28) {
  return formatOpenClaw(await snapshot(), limit);
}
