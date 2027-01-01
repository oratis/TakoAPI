import { z } from "zod";
import { Prisma } from "@prisma/client";

export const openRouterBase = "https://openrouter.ai/api/v1";
const model = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?::free)?$/),
  name: z.string(),
  context_length: z.number().int().positive(),
  pricing: z.object({ prompt: z.string(), completion: z.string(), request: z.string().nullish() }),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
  top_provider: z.object({ max_completion_tokens: z.number().int().positive().nullish() }).optional(),
  supported_parameters: z.array(z.string()),
});

// No floating-point conversion when importing a vendor's per-token price.
// Values outside our precision are left for manual review.
function perMillion(value: string) {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?(?:e-\d{1,2})?$/.test(value)) return null;
  const price = new Prisma.Decimal(value).times(1_000_000);
  return price.decimalPlaces() <= 6 && price.lte(100_000) ? price.toFixed(6) : null;
}

export function relayCandidate(value: unknown) {
  const row = model.safeParse(value).data;
  if (
    !row ||
    row.id.startsWith("openrouter/") ||
    !row.architecture.input_modalities.includes("text") ||
    !row.architecture.output_modalities.includes("text") ||
    !row.supported_parameters.includes("max_tokens")
  )
    return null;
  const input = perMillion(row.pricing.prompt),
    output = perMillion(row.pricing.completion);
  if (input === null || output === null || perMillion(row.pricing.request ?? "0") !== "0.000000") return null;
  if (row.id.endsWith(":free") && (Number(input) > 0 || Number(output) > 0)) return null;
  return {
    id: row.id,
    name: row.name,
    contextTokens: row.context_length,
    maxOutputTokens: row.top_provider?.max_completion_tokens ?? null,
    input,
    output,
  };
}

export async function readRelayModels() {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) throw new Error("OpenRouter binding is unavailable");
  const response = await fetch(openRouterBase + "/models/user", {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`OpenRouter catalog returned HTTP ${response.status}`);
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(await response.json());
  return data.map(relayCandidate).filter((c): c is NonNullable<typeof c> => !!c);
}
