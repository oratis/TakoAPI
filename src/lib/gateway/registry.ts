import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { cuddlerTransport, type Transport } from "./router";
import type { GatewayModel, PriceRevision, ProviderRoute } from "@prisma/client";

export const modelIdPattern = /^model:[a-z0-9][a-z0-9-]{0,47}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function modelsVisible(userId?: string) {
  if (process.env.TAKO_MODELS === "public") return true;
  return (
    process.env.TAKO_MODELS === "pilot" &&
    !!userId &&
    (process.env.TAKO_MODEL_PILOT_USERS ?? "")
      .split(",")
      .map((x) => x.trim())
      .includes(userId)
  );
}

export function playgroundEnabled() {
  return process.env.TAKO_PLAYGROUND !== "off";
}

// A route can only reference an operator-installed endpoint. Neither users
// nor the admin API supply URLs, credentials, arbitrary headers or paths.
export function configuredProvider(alias: string, region: string, model = ""): Transport | null {
  if (alias === "CUDDLER") return cuddlerTransport(model, region);
  if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(alias)) return null;
  const name = `TAKO_PROVIDER_${alias}`;
  const key = process.env[`${name}_KEY`]?.trim();
  const url = process.env[`${name}_URL`];
  if (!key || !url || process.env[`${name}_REGION`] !== region) return null;
  try {
    const endpoint = new URL(url);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
    const test =
      process.env.NODE_ENV !== "production" &&
      endpoint.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname);
    if (endpoint.protocol !== "https:" && !test) return null;
    return { url: endpoint.href, model, headers: { Authorization: `Bearer ${key}` } };
  } catch {
    return null;
  }
}

type Version = PriceRevision & { route: ProviderRoute | null };

// Rotate a credential without republishing the price. Switching the endpoint,
// model or routing policy requires a fresh review and a new revision.
export function providerBinding({ url, model, policy }: Transport) {
  return createHash("sha256")
    .update(JSON.stringify([url, model, policy]))
    .digest("hex");
}

export function boundProvider(route: ProviderRoute) {
  const transport = configuredProvider(route.alias, route.region, route.upstreamModel);
  return transport && providerBinding(transport) === route.binding ? transport : null;
}
export type ActiveModel = {
  model: GatewayModel;
  price: PriceRevision;
  route: ProviderRoute;
  rates: { input: string; output: string };
};

const currentPrice = {
  prices: {
    orderBy: { version: "desc" as const },
    take: 1,
    include: { route: true },
  },
};

export function resolve(record: GatewayModel & { prices: Version[] }): ActiveModel | null {
  const {
    prices: [price],
    ...model
  } = record;
  const now = Date.now();
  if (
    !model.enabled ||
    !price?.route ||
    price.version !== model.version ||
    price.effectiveAt.getTime() > now ||
    price.expiresAt.getTime() <= now ||
    process.env.TAKO_MODEL_EXECUTION !== "1"
  )
    return null;
  const transport = boundProvider(price.route);
  if (!transport) return null;
  // A zero estimate is not proof that a regular OpenRouter model is free.
  // Check the actual bound variant on discovery and again before admission.
  if (
    process.env.TAKO_MODEL_PAID !== "1" &&
    ((transport.policy && !transport.model.endsWith(":free")) ||
      price.inputUsd.gt(0) ||
      price.outputUsd.gt(0) ||
      price.route.inputCostUsd.gt(0) ||
      price.route.outputCostUsd.gt(0))
  )
    return null;
  return {
    model,
    price,
    route: price.route,
    rates: {
      input: price.inputUsd.toFixed(6),
      output: price.outputUsd.toFixed(6),
    },
  };
}

export async function availableModels(userId?: string) {
  if (!modelsVisible(userId) || process.env.TAKO_MODEL_EXECUTION !== "1") return [];
  const rows = await prisma.gatewayModel.findMany({
    where: { enabled: true },
    orderBy: [{ provider: "asc" }, { name: "asc" }, { id: "asc" }],
    include: currentPrice,
  });
  const active = rows.map(resolve).filter((m): m is ActiveModel => !!m);
  if (!active.length) return [];
  // The chat endpoint always resolves an exact historical Agent slug first.
  // An imported record must not leave an unreachable model in SDK discovery.
  const reserved = new Set(
    (
      await prisma.agent.findMany({
        where: { slug: { in: active.map((m) => m.model.id) } },
        select: { slug: true },
      })
    ).map((a) => a.slug)
  );
  return active.filter((m) => !reserved.has(m.model.id));
}

export async function resolveModel(id: string, userId: string) {
  if (!modelIdPattern.test(id) || !modelsVisible(userId)) return null;
  const row = await prisma.gatewayModel.findUnique({ where: { id }, include: currentPrice });
  return row && resolve(row);
}
