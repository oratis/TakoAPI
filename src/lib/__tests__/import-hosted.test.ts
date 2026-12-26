import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Card URL → the card served there. Anything else is unreachable.
const cards = vi.hoisted(() => ({ served: {} as Record<string, Record<string, unknown>> }));
vi.mock("@/lib/agentcard", () => ({
  AgentCardError: class extends Error {},
  fetchAgentCard: async (url: string) => {
    if (!cards.served[url]) throw new Error(`Could not reach ${url}`);
    return cards.served[url];
  },
}));

import { importHostedAgents } from "@/lib/import-hosted";

const upsert = vi.fn();
const findUnique = vi.fn();
const transaction = vi.fn();
const db = {
  user: { findFirst: async () => ({ id: "admin" }) },
  agent: { findUnique, upsert },
  agentSkillDef: { deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: transaction,
} as unknown as PrismaClient;

const CARD_URL = "https://a.example/c.json";
const card = { name: "Demo", description: "", endpointUrl: "https://a.example", cardUrl: CARD_URL, skills: [] };
const listed = { kind: "HOSTED", publisherId: "admin", cardUrl: CARD_URL, pricingModel: "FREE" };

const registry = vi.fn<(url: URL) => Promise<Response>>();
const run = (opts = {}) => importHostedAgents({ registryUrl: "https://registry.example", ...opts }, db);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", registry);
  registry.mockResolvedValue(Response.json([CARD_URL]));
  findUnique.mockResolvedValue(null);
  upsert.mockResolvedValue({ id: "a1" });
  cards.served = { [CARD_URL]: card };
});

describe("who charges for an agent follows its card, except where a price was set here", () => {
  const importing = async (chargesX402: boolean) => {
    cards.served = { [CARD_URL]: { ...card, chargesX402 } };
    expect(await run()).toEqual({ imported: 1, skipped: 0 });
    const { create, update } = upsert.mock.lastCall![0];
    return { create: create.paymentMode, update: update.paymentMode };
  };

  it.each([
    [true, "UPSTREAM_X402"],
    [false, "PLATFORM"],
  ])("records a new agent whose card declares x402: %s", async (declares, expected) => {
    expect((await importing(declares)).create).toBe(expected);
  });

  it.each([
    ["FREE", true, "UPSTREAM_X402"],
    ["FREE", false, "PLATFORM"],
    ["PER_CALL", true, "PLATFORM"], // or an agent could edit its card to stop us charging
  ])("refreshes a %s agent whose card declares x402: %s", async (pricingModel, declares, expected) => {
    findUnique.mockResolvedValue({ ...listed, pricingModel });
    expect((await importing(declares)).update).toBe(expected);
  });
});

it.each(["V0_3", "V1_0"])("stores the A2A version of the card, on a new agent and on a refresh: %s", async (a2aVersion) => {
  cards.served = { [CARD_URL]: { ...card, a2aVersion } };
  await run();
  const { create, update } = upsert.mock.lastCall![0];
  expect([create.a2aVersion, update.a2aVersion]).toEqual([a2aVersion, a2aVersion]);
});

describe("reading the registry", () => {
  // An entry as a2aregistry.org sends it: `url` is the service, not the card.
  const entry = (n: number) => ({ name: `Agent ${n}`, url: `https://${n}.example/a2a`, wellKnownURI: `https://${n}.example/card.json` });

  it("walks every page of the default registry and takes card URLs, not service URLs", async () => {
    const all = Array.from({ length: 25 }, (_, n) => entry(n));
    cards.served = Object.fromEntries(
      all.map((e, n) => [e.wellKnownURI, { ...card, name: e.name, cardUrl: e.wellKnownURI, endpointUrl: `https://${n}.example/a2a` }])
    );
    registry.mockImplementation(async (url) => {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return Response.json({ agents: all.slice(offset, offset + 10), total: all.length, limit: 10, offset });
    });

    expect(await run({ registryUrl: undefined })).toEqual({ imported: 25, skipped: 0 });
    expect(upsert.mock.calls.map(([q]) => q.create.cardUrl)).toEqual(all.map((e) => e.wellKnownURI));
    const asked = registry.mock.calls.map(([url]) => url);
    expect(asked.map((url) => url.searchParams.get("offset"))).toEqual([null, "10", "20"]);
    for (const url of asked) {
      expect(url.origin + url.pathname).toBe("https://a2aregistry.org/api/agents");
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ sort: "created", task_verified: "true" });
    }
  });

  it("stops when an index ignores the offset and repeats itself", async () => {
    registry.mockImplementation(async () => Response.json({ agents: [CARD_URL], total: 9 }));
    expect(await run()).toEqual({ imported: 1, skipped: 0 });
    expect(registry).toHaveBeenCalledTimes(2);
  });
});

// The importer only ever adds and refreshes: an agent missing from the index, or from
// all of it, stays as it is. `db` has no other write, so one would throw here.
describe("a failed or empty read changes nothing that is already listed", () => {
  beforeEach(() => void findUnique.mockResolvedValue(listed));
  const untouched = () => {
    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  };

  it("when the registry answers 404", async () => {
    registry.mockResolvedValue(new Response("404: Not Found", { status: 404 }));
    await expect(run()).rejects.toThrow("registry fetch failed: HTTP 404");
    untouched();
  });

  it("when a later page fails", async () => {
    registry.mockResolvedValueOnce(Response.json({ agents: [CARD_URL], total: 2 }));
    registry.mockResolvedValueOnce(new Response("", { status: 503 }));
    await expect(run()).rejects.toThrow("registry fetch failed: HTTP 503");
    untouched();
  });

  it.each([[[]], [{}], [null], [{ agents: [], total: 0 }], [{ agents: [{ name: "No URL" }], total: 1 }]])(
    "when the registry sends %j",
    async (body) => {
      registry.mockResolvedValue(Response.json(body));
      expect(await run()).toEqual({ imported: 0, skipped: 0 });
      untouched();
    }
  );

  it("when an agent's card cannot be fetched", async () => {
    cards.served = {};
    expect(await run()).toEqual({ imported: 0, skipped: 1 });
    untouched();
  });
});

describe("a card on another host that reuses a listed agent's name", () => {
  const OTHER = "https://b.example/c.json";
  beforeEach(() => {
    findUnique.mockResolvedValue(listed);
    registry.mockResolvedValue(Response.json([OTHER]));
    cards.served = { [CARD_URL]: card, [OTHER]: { ...card, cardUrl: OTHER, endpointUrl: "https://b.example" } };
  });

  it("is skipped while the listed agent still serves its card", async () => {
    expect(await run()).toEqual({ imported: 0, skipped: 1 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("replaces it, pending review, once the listed card is gone", async () => {
    delete cards.served[CARD_URL];
    expect(await run()).toEqual({ imported: 1, skipped: 0 });
    expect(upsert.mock.lastCall![0].update).toMatchObject({ endpointUrl: "https://b.example", status: "PENDING" });
  });
});
