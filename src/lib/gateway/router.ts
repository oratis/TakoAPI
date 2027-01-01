import { z } from "zod";
import { openRouterBase } from "./openrouter";

// Compatible with Cuddler apps/api/src/lib/{upstream-provider,ai}. Only
// text routes with an OpenAI-compatible wire can be admitted. Unknown direct
// prefixes must not silently fall through to a different vendor.
const direct = {
  openai: ["https://api.openai.com/v1", "OPENAI_API_KEY"],
  google: ["https://generativelanguage.googleapis.com/v1beta/openai", "GOOGLE_AI_API_KEY"],
  glm: ["https://open.bigmodel.cn/api/paas/v4", "GLM_API_KEY"],
  xai: ["https://api.x.ai/v1", "PLATFORM_XAI_PRIMARY_KEY"],
  byteplus: ["https://ark.ap-southeast.bytepluses.com/api/v3", "BYTEPLUS_SEEDANCE_API_KEY"],
  ark: ["https://ark.cn-beijing.volces.com/api/v3", "SEEDANCE_API_KEY"],
} as const;

export type Transport = {
  url: string;
  model: string;
  headers: Record<string, string>;
  policy?: {
    provider: { only: string[]; allow_fallbacks: false; require_parameters: true; data_collection: "deny" };
  };
};

const routing = z.record(
  z.string(),
  z.strictObject({
    region: z.string().regex(/^[a-z0-9-]{2,32}$/),
    provider: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._/-]{0,100}$/)
      .optional(),
  })
);

function httpsBase(raw?: string) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function configuredRoutes(): z.infer<typeof routing> {
  try {
    return routing.parse(JSON.parse(process.env.TAKO_CUDDLER_ROUTES || "{}"));
  } catch {
    return {};
  }
}

export function cuddlerTransport(candidate: string, region: string): Transport | null {
  const policy = configuredRoutes()[candidate];
  return policy && policy.region === region ? resolveTransport(candidate, policy) : null;
}

function resolveTransport(
  candidate: string,
  { region, provider }: z.infer<typeof routing>[string]
): Transport | null {
  const directId = /^([a-z]+):([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(candidate);
  if (directId) {
    const [, id, model] = directId;
    if (id === "azure") {
      const base = httpsBase(process.env.AZURE_OPENAI_ENDPOINT);
      const key = process.env.AZURE_OPENAI_KEY?.trim();
      const apiVersion = encodeURIComponent(process.env.AZURE_OPENAI_API_VERSION || "2024-10-21");
      if (!base || !key) return null;
      return {
        url: `${base}/openai/deployments/${model}/chat/completions?api-version=${apiVersion}`,
        model,
        headers: { "api-key": key },
      };
    }
    if (id === "selfhost") {
      const base = httpsBase(process.env.SELFHOST_INFERENCE_BASE_URL);
      const key = process.env.SELFHOST_INFERENCE_KEY?.trim();
      if (!base || !key) return null;
      return { url: base + "/chat/completions", model, headers: { Authorization: `Bearer ${key}` } };
    }
    if (!Object.hasOwn(direct, id)) return null;
    const [base, name] = direct[id as keyof typeof direct];
    const key = process.env[name]?.trim();
    return key ? { url: base + "/chat/completions", model, headers: { Authorization: `Bearer ${key}` } } : null;
  }
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (
    !key ||
    !provider ||
    !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?::free)?$/.test(candidate) ||
    candidate.startsWith("openrouter/")
  )
    return null;
  // Regional routing is selected by hostname. If the organization has no
  // access, the regional request must fail instead of using the global URL.
  if (region !== "global" && region !== "us" && region !== "eu") return null;
  const base = region === "global" ? openRouterBase : `https://${region}.openrouter.ai/api/v1`;
  return {
    url: base + "/chat/completions",
    model: candidate,
    headers: { Authorization: `Bearer ${key}`, "HTTP-Referer": "https://takoapi.com", "X-Title": "TakoAPI" },
    policy: {
      provider: {
        only: [provider],
        allow_fallbacks: false,
        require_parameters: true,
        data_collection: "deny",
      },
    },
  };
}

// Admin-only projection. Do not return keys, hosts or the full transport.
// Bindings are read locally and confer no authority to publish a quote.
export function installedRoutes() {
  const routes: Array<{ id: string; region: string; provider?: string }> = [];
  for (const [id, policy] of Object.entries(configuredRoutes())) {
    const transport = resolveTransport(id, policy);
    if (!transport || id.length > 150) continue;
    routes.push({ id, region: policy.region, ...(transport.policy && { provider: policy.provider }) });
  }
  return routes.sort((a, b) => a.id.localeCompare(b.id, "en"));
}

export function relayBindings() {
  const allowed = new Map<string, { region: string; provider: string }>();
  for (const { id, region, provider } of installedRoutes()) {
    if (provider) allowed.set(id, { region, provider });
  }
  return allowed;
}
