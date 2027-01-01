import { prisma } from "@/lib/prisma";
import { resolve } from "./registry";
import { installedRoutes } from "./router";

// A form projection deliberately distinct from both the catalog and the
// transport. Neither bindings nor provider credentials are editable here.
export async function managementView() {
  const models = await prisma.gatewayModel.findMany({
    orderBy: { id: "asc" },
    include: {
      prices: { take: 1, orderBy: { version: "desc" }, include: { route: true } },
    },
  });
  const exposure = process.env.TAKO_MODELS;
  const audience = exposure === "public" || exposure === "pilot" ? exposure : "off";
  return {
    audience,
    routes: installedRoutes(),
    canImport: !!process.env.OPENROUTER_API_KEY?.trim(),
    execution: process.env.TAKO_MODEL_EXECUTION === "1",
    paid: process.env.TAKO_MODEL_PAID === "1",
    models: models.map((row) => {
      const {
        prices: [price],
        createdAt,
        updatedAt,
        ...model
      } = row;
      const route = price?.route;
      return {
        ...model,
        createdAt: createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
        listed: audience !== "off" && !!resolve(row),
        expiresAt: price?.expiresAt.toISOString(),
        inputUsd: price?.inputUsd.toFixed(6),
        outputUsd: price?.outputUsd.toFixed(6),
        route: route
          ? {
              alias: route.alias,
              upstreamModel: route.upstreamModel,
              region: route.region,
              tokenField: route.tokenField,
              inputCostUsd: route.inputCostUsd.toFixed(6),
              outputCostUsd: route.outputCostUsd.toFixed(6),
            }
          : null,
      };
    }),
  };
}

export type Management = Awaited<ReturnType<typeof managementView>>;
export type ManagedModel = Management["models"][number];
