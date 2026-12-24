import type { PrismaClient } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";

const cards = vi.hoisted(() => ({ next: {} as Record<string, unknown> }));
vi.mock("@/lib/agentcard", () => ({
  AgentCardError: class extends Error {},
  fetchAgentCard: async () => cards.next,
}));

import { importHostedAgents } from "@/lib/import-hosted";

// Who charges for an agent follows its card, except where a price was set here.

const upsert = vi.fn();
const findUnique = vi.fn();
const db = {
  user: { findFirst: async () => ({ id: "admin" }) },
  agent: { findUnique, upsert },
  agentSkillDef: { deleteMany: async () => ({}) },
} as unknown as PrismaClient;

const card = { name: "Demo", description: "", endpointUrl: "https://a.example", cardUrl: "https://a.example/c.json", skills: [] };
const importing = async (chargesX402: boolean) => {
  cards.next = { ...card, chargesX402 };
  expect(await importHostedAgents({ registryUrl: "https://registry.example" }, db)).toEqual({ imported: 1, skipped: 0 });
  const { create, update } = upsert.mock.lastCall![0];
  return { create: create.paymentMode, update: update.paymentMode };
};

beforeEach(() => {
  vi.stubGlobal("fetch", async () => Response.json(["https://a.example/c.json"]));
  findUnique.mockResolvedValue(null);
});

it("records that a new agent charges its callers itself", async () => {
  expect((await importing(true)).create).toBe("UPSTREAM_X402");
  expect((await importing(false)).create).toBe("PLATFORM");
});

it.each([
  ["FREE", true, "UPSTREAM_X402"],
  ["FREE", false, "PLATFORM"],
  ["PER_CALL", true, "PLATFORM"], // or an agent could edit its card to stop us charging
])("refreshes a %s agent whose card declares x402: %s", async (pricingModel, declares, expected) => {
  findUnique.mockResolvedValue({ kind: "HOSTED", publisherId: "admin", cardUrl: card.cardUrl, pricingModel, id: "a1" });
  expect((await importing(declares)).update).toBe(expected);
});
