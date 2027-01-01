import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { configuredProvider, modelIdPattern, providerBinding, slugPattern } from "./registry";
import { usdPattern } from "./prices";

const rate = z
  .string()
  .regex(usdPattern)
  .refine((value) => Number(value) <= 100_000);
const identity = {
  id: z.string().regex(modelIdPattern),
  expectedVersion: z.int().nonnegative().max(2_147_483_646),
};

export const publicationSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("pause"),
    ...identity,
  }),
  z.strictObject({
    action: z.literal("publish"),
    ...identity,
    slug: z.string().max(140).regex(slugPattern),
    provider: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(1000),
    contextTokens: z.int().min(2).max(10_000_000),
    maxOutputTokens: z.int().positive().max(1_000_000),
    streaming: z.boolean(),
    inputUsd: rate,
    outputUsd: rate,
    expiresAt: z.iso.datetime(),
    route: z.strictObject({
      alias: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
      region: z.string().regex(/^[a-z0-9-]{2,32}$/),
      upstreamModel: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,149}$/),
      tokenField: z.enum(["max_tokens", "max_completion_tokens"]),
      inputCostUsd: rate,
      outputCostUsd: rate,
    }),
    // Explicit operator sign-off on use rights, processing region, text
    // and streaming tests, exact counters and enforced token limits.
    approved: z.literal(true),
  }),
]);

export async function publish(input: z.infer<typeof publicationSchema>, adminId: string) {
  let binding: string | undefined;
  if (input.action === "publish") {
    if (input.maxOutputTokens >= input.contextTokens || Date.parse(input.expiresAt) <= Date.now()) {
      return { error: "Invalid context or expired price", status: 400 };
    }
    const transport = configuredProvider(input.route.alias, input.route.region, input.route.upstreamModel);
    if (!transport) {
      return { error: "Provider deployment is unavailable", status: 409 };
    }
    if (
      transport.policy &&
      (input.route.tokenField !== "max_tokens" ||
        (transport.model.endsWith(":free") &&
          (Number(input.route.inputCostUsd) > 0 || Number(input.route.outputCostUsd) > 0)))
    ) {
      return { error: "Use the supported token limit and cost cap for this route", status: 400 };
    }
    binding = providerBinding(transport);
  }
  const conflict = { error: "Identity or version conflict", status: 409 };
  try {
    return await prisma.$transaction(async (tx) => {
      const { id, expectedVersion } = input;
      const existing = await tx.gatewayModel.findUnique({ where: { id } });
      if ((existing?.version ?? 0) !== expectedVersion) return conflict;
      const version = expectedVersion + 1;
      if (input.action === "pause") {
        if (!existing) return conflict;
        const { count } = await tx.gatewayModel.updateMany({
          where: { id, version: expectedVersion },
          data: { enabled: false, version },
        });
        if (!count) return conflict;
      } else {
        if (
          (existing && (existing.slug !== input.slug || existing.provider !== input.provider)) ||
          (await tx.agent.findUnique({ where: { slug: id }, select: { id: true } }))
        )
          return conflict;
        const {
          slug,
          name,
          provider,
          description,
          contextTokens,
          maxOutputTokens,
          streaming,
          route,
          inputUsd,
          outputUsd,
        } = input;
        const data = {
          slug,
          name,
          provider,
          description,
          contextTokens,
          maxOutputTokens,
          streaming,
          enabled: true,
          version,
        };
        if (existing) {
          const { count } = await tx.gatewayModel.updateMany({ where: { id, version: expectedVersion }, data });
          if (!count) return conflict;
        } else {
          await tx.gatewayModel.create({ data: { id, ...data } });
        }
        if (!binding) throw new Error("No approved route");
        await tx.priceRevision.create({
          data: {
            modelId: id,
            version,
            inputUsd,
            outputUsd,
            expiresAt: new Date(input.expiresAt),
            route: { create: { ...route, binding } },
          },
        });
      }
      await tx.adminLog.create({
        data: {
          adminId,
          action: `gateway.${input.action}`,
          targetType: "GatewayModel",
          targetId: id,
          detail: JSON.stringify({ version, approved: input.action === "publish" }),
        },
      });
      return { id, version, status: 200 };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return conflict;
    throw error;
  }
}
