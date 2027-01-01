import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";
import { CATALOG_TAGS } from "@/lib/catalog";
import { isScenarioSlug } from "@/lib/scenarios";
import { prisma } from "@/lib/prisma";
import { starterAgent, type AgentChoice } from "@/lib/first-call";
import { availableModels, type ActiveModel } from "./registry";
import type { Target, AgentTarget, ModelTarget } from "./target";
import type { Agent } from "@prisma/client";

type AgentTerms = Pick<
  Agent,
  "id" | "endpointUrl" | "a2aVersion" | "pricingModel" | "unitPriceUsd" | "paymentMode"
>;
export function agentQuote(a: AgentTerms) {
  const revision = createHash("sha256")
    .update(JSON.stringify([a.id, a.endpointUrl, a.pricingModel, a.unitPriceUsd, a.paymentMode]))
    .digest("hex")
    .slice(0, 24);
  const price: AgentTarget["price"] =
    a.paymentMode === "UPSTREAM_X402"
      ? { unit: "upstream", amount: null }
      : a.pricingModel === "FREE"
        ? { unit: "free", amount: "0.000000" }
        : Number(a.unitPriceUsd) > 0
          ? { unit: "call", amount: Number(a.unitPriceUsd).toFixed(6) }
          : { unit: "unknown", amount: null };
  return { revision, price };
}
export function canTestAgent(
  a: AgentTerms & Pick<Agent, "protocols" | "kind" | "healthStatus" | "slug" | "name" | "securitySchemes">
) {
  return (
    a.kind === "HOSTED" &&
    !!a.endpointUrl &&
    a.protocols.includes("A2A") &&
    a.healthStatus === "ok" &&
    agentQuote(a).price.amount !== null &&
    !!starterAgent([a as AgentChoice])
  );
}

async function loadAgents(): Promise<AgentTarget[]> {
  const rows = await prisma.agent.findMany({
    where: {
      status: "APPROVED",
      kind: "HOSTED",
      endpointUrl: { not: null },
      protocols: { has: "A2A" },
      OR: [{ healthStatus: null }, { healthStatus: { not: "down" } }],
    },
    orderBy: [{ featured: "desc" }, { callsCount: "desc" }, { slug: "asc" }],
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      scenarios: true,
      kind: true,
      protocols: true,
      securitySchemes: true,
      endpointUrl: true,
      healthStatus: true,
      streaming: true,
      a2aVersion: true,
      paymentMode: true,
      pricingModel: true,
      unitPriceUsd: true,
      updatedAt: true,
      publisher: { select: { name: true, username: true } },
    },
  });
  return rows.filter((row) => row.endpointUrl).map(publicAgent);
}

type PublicAgentRow = Parameters<typeof canTestAgent>[0] &
  Pick<Agent, "description" | "streaming" | "updatedAt" | "scenarios"> & {
    publisher: { name: string | null; username: string | null };
  };

export function publicAgent(a: PublicAgentRow): AgentTarget {
  return {
    kind: "agent",
    scenarios: [...new Set(a.scenarios.filter(isScenarioSlug))],
    id: a.slug,
    slug: a.slug,
    name: a.name,
    description: a.description.slice(0, 400),
    provider: a.publisher.username || a.publisher.name || "—",
    version: a.a2aVersion === "V1_0" ? "1.0" : "0.3",
    health: a.healthStatus,
    streaming: a.streaming,
    protocols: ["A2A", "OPENAI_COMPAT", "MCP"],
    updatedAt: a.updatedAt.toISOString(),
    collector: a.paymentMode === "UPSTREAM_X402" ? "upstream" : "platform",
    runnable: canTestAgent(a),
    ...agentQuote(a),
  };
}

const cachedAgents = unstable_cache(loadAgents, ["gateway-public-agents-v2"], {
  revalidate: 60,
  tags: [CATALOG_TAGS.agents],
});

// The marketplace also contains repositories. Reuse the actual API inventory
// so a scenario count and its deep link show the same set of callable agents.
export async function scenarioCoverage() {
  const agents = await cachedAgents();
  const counts = new Map<string, number>();
  for (const agent of agents) {
    for (const slug of agent.scenarios) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return { counts, total: agents.length };
}

// Quick search has a separate shelf for each resource type. Never pass a
// repository or installable skill to the API picker, billing or playground.
export async function communitySuggestions(query: string) {
  const match = { contains: query.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
  const options = {
    select: { slug: true, name: true },
    orderBy: [{ stars: { sort: "desc" as const, nulls: "last" as const } }, { slug: "asc" as const }],
    take: 3,
  };
  const [projects, skills] = await Promise.allSettled([
    prisma.agent.findMany({
      ...options,
      where: {
        status: "APPROVED",
        kind: "PROJECT",
        OR: [{ name: match }, { slug: match }, { description: match }, { repoOwner: match }],
      },
    }),
    prisma.skill.findMany({
      ...options,
      orderBy: [{ downloads: "desc" }, { slug: "asc" }],
      where: {
        status: "APPROVED",
        OR: [{ name: match }, { slug: match }, { brief: match }, { description: match }, { author: match }],
      },
    }),
  ]);
  return {
    projects: projects.status === "fulfilled" ? projects.value : [],
    skills: skills.status === "fulfilled" ? skills.value : [],
    partial: projects.status === "rejected" || skills.status === "rejected",
  };
}

export function publicModel({ model, price, rates }: ActiveModel): ModelTarget {
  return {
    kind: "model",
    id: model.id,
    slug: model.slug,
    provider: model.provider,
    name: model.name,
    description: model.description,
    contextTokens: model.contextTokens,
    maxOutputTokens: model.maxOutputTokens,
    streaming: model.streaming,
    protocols: ["OPENAI_COMPAT"],
    runnable: true,
    collector: "platform",
    revision: price.id,
    updatedAt: price.effectiveAt.toISOString(),
    expiresAt: price.expiresAt.toISOString(),
    price: { unit: "million_tokens", ...rates },
  };
}

// Only the anonymous Agent projection is cached. Provider configuration,
// effective prices and pilot access are evaluated on every read.
export async function getInventory(userId?: string) {
  const [models, agents] = await Promise.allSettled([availableModels(userId), cachedAgents()]);
  const targets: Target[] = [
    ...(models.status === "fulfilled" ? models.value.map(publicModel) : []),
    ...(agents.status === "fulfilled" ? agents.value : []),
  ];
  return { targets, partial: models.status === "rejected" || agents.status === "rejected" };
}
