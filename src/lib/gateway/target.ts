import type { TokenPrices } from "./prices";

type Base = {
  id: string;
  slug: string;
  provider: string;
  name: string;
  description: string;
  streaming: boolean;
  protocols: string[];
  runnable: boolean;
  revision: string;
  updatedAt: string;
};

export type AgentTarget = Base & {
  kind: "agent";
  scenarios: string[];
  version: string;
  health: string | null;
  collector: "platform" | "upstream";
  price: { unit: "free" | "call" | "unknown" | "upstream"; amount: string | null };
};

export type ModelTarget = Base & {
  kind: "model";
  contextTokens: number;
  maxOutputTokens: number;
  collector: "platform";
  expiresAt: string;
  price: { unit: "million_tokens" } & TokenPrices;
};

export type Target = ModelTarget | AgentTarget;
export function free(target: Target) {
  return target.kind === "model"
    ? Number(target.price.input) === 0 && Number(target.price.output) === 0
    : target.price.unit === "free";
}
export function targetUrl(target: Target) {
  return `/${target.kind === "model" ? "models" : "agents"}/${encodeURIComponent(target.slug)}`;
}
export function forTarget(path: string, id: string) {
  return `${path}${path.includes("?") ? "&" : "?"}target=${encodeURIComponent(id)}`;
}

export function validSearch(value: string) {
  return value.length <= 120 && safeValue(value);
}

export function communityDestination(scope: string, term: string) {
  const q = term.trim();
  if (!q || !validSearch(q)) return null;
  if (scope === "skills") return { pathname: "/skills", query: { q } };
  if (scope === "projects") return { pathname: "/agents", query: { q, kind: "PROJECT" } };
  if (scope === "agents") return { pathname: "/agents", query: { q } };
  return null;
}

export function safeValue(value: string) {
  return value.length <= 160 && !/(?:tako_(?:live|test)_|sk-[A-Za-z0-9_-]{10,}|bearer\s|[\r\n])/i.test(value);
}

// Never forward arbitrary URL values to an identity provider or to analytics.
// Only public controls and opaque request IDs may survive a sign-in.
export function signInReturn(path: string, params: URLSearchParams) {
  const preserved = new URLSearchParams();
  if (path === "/profile") {
    const skills = params.get("tab") === "skills";
    const status = params.get("status");
    if (skills) preserved.set("tab", "skills");
    if (status && (["APPROVED", "PENDING", "REJECTED"].includes(status) || (!skills && status === "DISABLED"))) {
      preserved.set("status", status);
    }
    return path + (preserved.size ? "?" + preserved : "");
  }
  for (const key of [
    "tab",
    "target",
    "request",
    "id",
    "from",
    "until",
    "outcome",
    "type",
    "provider",
    "protocol",
    "scenario",
    "price",
    "stream",
    "sort",
    "page",
    "q",
    "kind",
  ]) {
    const value = params.get(key);
    if (value && safeValue(value)) preserved.set(key, value);
  }
  return path + (preserved.size ? "?" + preserved : "");
}

export function filterTargets(targets: Target[], params: URLSearchParams) {
  const q = params.get("q")?.trim().toLowerCase() ?? "";
  if (!validSearch(q)) return [];
  const [kind, provider, protocol, price, stream] = ["type", "provider", "protocol", "price", "stream"].map((k) =>
    params.get(k)
  );
  const scenario = params.get("scenario");
  const results = targets.filter((t) => {
    if (scenario && (t.kind !== "agent" || !t.scenarios.includes(scenario))) return false;
    if (kind && t.kind !== kind) return false;
    if (provider && t.provider !== provider) return false;
    if (stream && t.streaming !== (stream === "1")) return false;
    if (protocol && !t.protocols.includes(protocol)) return false;
    if (price === "free" && !free(t)) return false;
    if (price === "paid" && (free(t) || t.collector !== "platform" || t.price.unit === "unknown")) return false;
    if (price === "upstream" && t.collector !== "upstream") return false;
    return !q || [t.name, t.id, t.description, t.provider].some((v) => v.toLowerCase().includes(q));
  });
  if (params.get("sort") === "name")
    results.sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id, "en"));
  return results;
}
