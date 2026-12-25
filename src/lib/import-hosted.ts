import { Prisma, type PrismaClient, type AgentStatus } from "@prisma/client";
import { fetchAgentCard, AgentCardError } from "@/lib/agentcard";
import { classifyScenarios } from "@/lib/scenarios";
import { paymentModeFor } from "@/lib/x402/upstream";

// Import REAL hosted A2A agents (kind=HOSTED) into the registry from a list of
// AgentCard URLs. Each URL is fetched and validated as an A2A AgentCard
// (src/lib/agentcard.ts) before insert; unreachable/invalid cards are skipped.
// Idempotent: upserts by slug and refreshes skills + scenarios. Shared by
// scripts/import-hosted-agents.ts (CLI) and /api/cron/import-hosted (cron).
//
// NOTE: these are THIRD-PARTY agents. Default status is PENDING so an admin
// reviews them in /admin/agents before they go public; pass APPROVED to
// auto-approve.

// Community-maintained directory of live, hosted A2A agents: the public API of
// a2aregistry.org (https://github.com/prassanna-ravishankar/a2a-registry). Anyone can
// register an agent there, so ask only for those whose card is valid and which answered
// the registry's own daily test call: the rest would fill the review queue with agents
// the gateway cannot call. sort=created is the API's stable order, needed for paging.
const DEFAULT_REGISTRY =
  "https://a2aregistry.org/api/agents?sort=created&limit=100&healthy=true&conformance=standard&task_verified=true";

const REGISTRY_TIMEOUT_MS = 30_000; // per page
const MAX_PAGES = 50;
// Cards fetched at once. One at a time, a few hundred would outlast the cron request.
const FETCH_CONCURRENCY = 10;

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 80);
}

// Origin (scheme://host) of a URL, for comparing an existing card's host with an
// incoming one. Returns null when the input can't be parsed.
function originOf(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.host}`;
  } catch {
    return null;
  }
}

const dedupe = (a: string[]) => Array.from(new Set(a));

// The AgentCard URL of one index entry: a plain string, or an object with a
// wellKnownURI / cardUrl / url / endpoint field. wellKnownURI comes first because
// a2aregistry.org entries also carry `url`, which there is the service endpoint.
function cardUrlOf(entry: unknown): string {
  if (typeof entry === "string") return entry;
  const o = entry as { wellKnownURI?: unknown; cardUrl?: unknown; url?: unknown; endpoint?: unknown } | null;
  const url = o?.wellKnownURI ?? o?.cardUrl ?? o?.url ?? o?.endpoint;
  return typeof url === "string" ? url : "";
}

// Read a registry index: a bare array, or an object whose first array-valued property
// holds the entries (e.g. { agents: [...] }). One that also reports a `total` above what
// it sent is read page by page through `offset`. Any failed page fails the whole read.
async function loadRegistry(registryUrl: string): Promise<string[]> {
  const urls = new Set<string>();
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(registryUrl);
    if (offset > 0) url.searchParams.set("offset", String(offset));
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`registry fetch failed: HTTP ${res.status} (${url})`);
    const json: unknown = await res.json();
    const index = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
    const entries: unknown[] = Array.isArray(json) ? json : (Object.values(index).find(Array.isArray) ?? []);

    const known = urls.size;
    for (const cardUrl of entries.map(cardUrlOf)) if (cardUrl) urls.add(cardUrl);
    offset += entries.length;
    const total = typeof index.total === "number" ? index.total : 0;
    // A page with nothing new means the index ignores `offset` and is repeating itself.
    if (offset >= total || urls.size === known) return [...urls];
  }
  throw new Error(`registry did not finish paging after ${MAX_PAGES} pages (${registryUrl})`);
}

// Resolve the list of AgentCard URLs from a local file, a registry index URL,
// or the default community registry.
async function loadUrls(registryUrl: string | undefined, cardsFile: string | undefined): Promise<string[]> {
  if (cardsFile) {
    const fs = await import("node:fs/promises");
    const text = await fs.readFile(cardsFile, "utf8");
    return dedupe(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
  }
  return loadRegistry(registryUrl || DEFAULT_REGISTRY);
}

// Whether the card an existing entry was imported from is still served under its name.
async function stillServed(cardUrl: string, slug: string): Promise<boolean> {
  try {
    return slugify((await fetchAgentCard(cardUrl)).name) === slug;
  } catch {
    return false;
  }
}

export type ImportHostedOpts = {
  registryUrl?: string;
  cardsFile?: string;
  status?: AgentStatus;
  max?: number;
  onProgress?: (m: string) => void;
};

export type ImportHostedResult = { imported: number; skipped: number };

/**
 * Validate and upsert hosted A2A agents (kind=HOSTED) from a registry index or
 * card-URL list. Idempotent (upserts by slug, refreshes skills + scenarios).
 * Pass a PrismaClient as `db` to target a specific database (e.g. prod via proxy).
 * Default status is PENDING; pass APPROVED to auto-approve.
 */
export async function importHostedAgents(
  opts: ImportHostedOpts,
  db: PrismaClient
): Promise<ImportHostedResult> {
  const status: AgentStatus = opts.status === "APPROVED" ? "APPROVED" : "PENDING";
  const max = opts.max ?? 0;
  const log = opts.onProgress ?? (() => {});

  const pub = await db.user.findFirst({ where: { role: "admin" }, select: { id: true } });
  if (!pub) throw new Error("no admin publisher found — create an admin user first");

  let urls = await loadUrls(opts.registryUrl, opts.cardsFile);
  if (max > 0) urls = urls.slice(0, max);
  log(`registry: ${urls.length} card URL(s); status=${status}`);

  let ok = 0;
  let failed = 0;
  let batch: ReturnType<typeof fetchAgentCard>[] = [];
  for (const [i, url] of urls.entries()) {
    // Fetch cards a batch at a time; write them one by one, in index order.
    if (i % FETCH_CONCURRENCY === 0) {
      batch = urls.slice(i, i + FETCH_CONCURRENCY).map((u) => fetchAgentCard(u));
      await Promise.allSettled(batch);
    }
    try {
      const card = await batch[i % FETCH_CONCURRENCY];
      const slug = slugify(card.name);
      if (!slug) {
        log(`✗ ${url} — empty slug from card name`);
        failed++;
        continue;
      }

      // Ownership + same-origin guards. The registry importer upserts by
      // slugify(card.name); without these, a card whose name collides with an
      // existing entry would silently overwrite that entry's endpoint (and keep
      // its APPROVED status). Since anyone can register an agent in the default
      // registry, that's a takeover vector. Rules:
      //   1. Only refresh rows this importer owns (publisherId === pub.id) — never
      //      touch a user's submitted agent.
      //   2. A hosted card must not overwrite a non-HOSTED (PROJECT) entry.
      //   3. If the card's host differs from the stored one while the stored card is
      //      still served, these are two agents with one name: keep the one we have.
      //      Otherwise anyone could take a listed agent down by reusing its name.
      //   4. If the stored card is gone, treat it as a possible takeover / migration:
      //      refresh fields but drop to PENDING so an admin re-approves the new
      //      endpoint before it serves traffic.
      const existing = await db.agent.findUnique({
        where: { slug },
        select: { kind: true, publisherId: true, cardUrl: true, pricingModel: true },
      });
      if (existing && existing.publisherId !== pub.id) {
        log(`↷ ${slug} — owned by another publisher; skipping`);
        failed++;
        continue;
      }
      if (existing && existing.kind !== "HOSTED") {
        log(`↷ ${slug} — existing ${existing.kind} entry; a hosted card must not overwrite it; skipping`);
        failed++;
        continue;
      }
      const existingOrigin = originOf(existing?.cardUrl);
      const crossOrigin = !!existingOrigin && existingOrigin !== originOf(card.cardUrl);
      if (crossOrigin && (await stillServed(existing!.cardUrl!, slug))) {
        log(`↷ ${slug} — name already used by ${existingOrigin}, which still serves its card; skipping`);
        failed++;
        continue;
      }

      const scenarios = classifyScenarios(
        [card.name, card.description, card.skills.map((s) => s.name).join(" ")].join(" ")
      );
      const security =
        card.securitySchemes == null ? undefined : (card.securitySchemes as Prisma.InputJsonValue);

      const agent = await db.agent.upsert({
        where: { slug },
        select: { id: true },
        update: {
          name: card.name,
          description: card.description || card.name,
          endpointUrl: card.endpointUrl,
          a2aVersion: card.a2aVersion,
          cardUrl: card.cardUrl,
          streaming: card.streaming,
          pushNotify: card.pushNotify,
          paymentMode: paymentModeFor(card, existing?.pricingModel ?? "FREE"),
          securitySchemes: security,
          cardFetchedAt: new Date(),
          scenarios,
          // Endpoint moved to a new host → force re-review before it's public.
          ...(crossOrigin ? { status: "PENDING" as AgentStatus } : {}),
        },
        create: {
          slug,
          name: card.name,
          description: card.description || card.name,
          kind: "HOSTED",
          status,
          publisherId: pub.id,
          protocols: ["A2A"],
          endpointUrl: card.endpointUrl,
          a2aVersion: card.a2aVersion,
          cardUrl: card.cardUrl,
          streaming: card.streaming,
          pushNotify: card.pushNotify,
          securitySchemes: security,
          pricingModel: "FREE",
          paymentMode: paymentModeFor(card, "FREE"),
          cardFetchedAt: new Date(),
          scenarios,
        },
      });

      // Refresh the agent's declared skills from the card. In one transaction, so a run
      // cut short here cannot leave a listed agent without skills.
      await db.$transaction([
        db.agentSkillDef.deleteMany({ where: { agentId: agent.id } }),
        db.agentSkillDef.createMany({
          data: card.skills.map((s) => ({
            agentId: agent.id,
            skillKey: s.skillKey,
            name: s.name,
            description: s.description ?? undefined,
            inputModes: s.inputModes,
            outputModes: s.outputModes,
            examples: s.examples,
          })),
        }),
      ]);

      log(
        `✓ ${slug} — ${card.skills.length} skill(s), scenarios: ${scenarios.join("/") || "none"}` +
          (crossOrigin ? " [host changed → status reset to PENDING for re-review]" : "")
      );
      ok++;
    } catch (e) {
      const msg = e instanceof AgentCardError ? e.message : (e as Error).message;
      log(`✗ ${url} — ${msg}`);
      failed++;
    }
  }
  log(`Done: ${ok} imported/updated, ${failed} skipped (status=${status}).`);
  return { imported: ok, skipped: failed };
}
