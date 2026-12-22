import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PAY_TO } from "@/lib/x402/__tests__/support";

// The registry is cached and public, and x402 may be listed only for some of its readers.

const row = (slug: string, changes: Record<string, unknown> = {}) => ({
  slug,
  name: slug,
  description: slug,
  kind: "HOSTED",
  cardUrl: null,
  endpointUrl: "https://agent.example",
  protocols: ["A2A"],
  streaming: false,
  pricingModel: "PER_CALL",
  unitPriceUsd: "0.05",
  paymentMode: "PLATFORM",
  githubUrl: null,
  stars: null,
  category: null,
  skills: [],
  ...changes,
});

vi.mock("next/cache", () => ({ unstable_cache: (load: unknown) => load }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      groupBy: async () => [
        { kind: "HOSTED", _count: { _all: 5 } },
        { kind: "PROJECT", _count: { _all: 1 } },
      ],
      findMany: async ({ where }: { where: { kind: string } }) =>
        where.kind === "HOSTED"
          ? [
              row("payable"),
              row("expensive", { unitPriceUsd: "5" }),
              row("free", { pricingModel: "FREE", unitPriceUsd: null }),
              row("per-token", { pricingModel: "PER_TOKEN" }),
              row("charges-itself", { paymentMode: "UPSTREAM_X402" }),
            ]
          : [row("project", { kind: "PROJECT", endpointUrl: null, pricingModel: "FREE", unitPriceUsd: null })],
    },
  },
}));

import { GET } from "../route";

const get = (country?: string) =>
  GET(
    new NextRequest("https://takoapi.example/api/registry?format=json", {
      headers: country ? { "x-country": country } : {},
    })
  );

beforeEach(() => {
  vi.stubEnv("X402_ENABLED", "true");
  vi.stubEnv("X402_PAY_TO", PAY_TO);
  vi.stubEnv("X402_NETWORK", undefined);
  vi.stubEnv("X402_FACILITATOR_URL", undefined);
  vi.stubEnv("CDP_API_KEY_ID", undefined);
  vi.stubEnv("TAKO_COUNTRY_HEADER", "x-country");
  vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", undefined);
});

it("lists how each agent can be paid", async () => {
  const body = await (await get("DE")).json();
  expect(body.paymentMethods).toEqual([
    { type: "credit" },
    { type: "x402", scheme: "exact", network: "eip155:84532", asset: "USDC", minUsd: 0.02, maxUsd: 1 },
  ]);
  const types = Object.fromEntries(
    body.agents.map((a: { slug: string; paymentMethods: { type: string }[] }) => [
      a.slug,
      a.paymentMethods.map((m) => m.type),
    ])
  );
  expect(types).toEqual({
    payable: ["credit", "x402"],
    expensive: ["credit"],
    free: [],
    "per-token": ["credit"],
    "charges-itself": ["upstream-x402"],
    project: [],
  });
});

it("says nothing about it to a caller who may not use it, nor lets a shared cache mix the two", async () => {
  const allowed = await get("DE");
  const blocked = await get("CN");
  for (const res of [allowed, blocked]) expect(res.headers.get("cache-control")).toMatch(/^private/);
  expect(await blocked.text()).not.toMatch(/payment|x402|USDC/i);
});

it("is unchanged, and still publicly cacheable, while x402 is off", async () => {
  vi.stubEnv("X402_ENABLED", undefined);
  const res = await get("DE");
  expect(res.headers.get("cache-control")).toMatch(/^public/);
  expect(await res.text()).not.toMatch(/payment|x402|USDC/i);
});
