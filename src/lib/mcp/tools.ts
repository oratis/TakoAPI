// MCP tool definitions for the TakoAPI server — a thin facade over TakoAPI's
// OWN public REST/gateway API. Kept transport-agnostic so the hand-rolled
// JSON-RPC route (src/app/mcp/route.ts) — or a future SDK transport — can reuse
// them unchanged.
//
// SECURITY: the origin these tools call is a SERVER-SIDE CONSTANT. It is NEVER
// derived from an incoming request header (Host/X-Forwarded-Host), which would
// be an SSRF / self-loopback-injection vector.
import { SITE_URL } from "@/lib/seo";
import { paymentHeaders, paymentRequiredResult, settlementMeta } from "./x402";

export const TAKOAPI_ORIGIN = (process.env.TAKOAPI_MCP_ORIGIN || SITE_URL).replace(/\/$/, "");

export type ToolContext = {
  token?: string;
  /** Set when this caller may pay with x402. */
  x402?: {
    /** The payment that came with the call, exactly as sent. */
    payment?: unknown;
    /**
     * Who is calling, for the gateway: it sees this server otherwise, and would give every
     * MCP user without a key one shared rate limit.
     */
    callerHeaders: Record<string, string>;
  };
};

/** An MCP `CallToolResult`, as far as these tools use it. */
export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
};

export type McpTool = {
  name: string;
  description: string;
  /** JSON Schema (object) describing the tool input — advertised in tools/list. */
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  /** Added to the description for callers who may pay with x402. */
  x402Description?: string;
  /** A string is shorthand for a result with that text and nothing else. */
  invoke: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string | ToolResult>;
};

/** Runtime/upstream failure — surfaced to the model as an `isError` tool result. */
export class ToolError extends Error {}

// The registry lists two kinds of entry and only one of them can be called. A model
// that cannot tell them apart will happily pick a GitHub repo and get a gateway
// error, so every tool that can surface a PROJECT row says so in its own output —
// tool descriptions alone are read once, tool results are read every time.
const PROJECT_CAVEAT =
  'Entries with kind="PROJECT" are open-source repositories listed for discovery only: they have no TakoAPI endpoint, and invoke_agent will fail on them. Only kind="HOSTED" agents can be invoked. Point the user at the repo instead, or search again with kind="HOSTED".';

// ---- helpers ---------------------------------------------------------------
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}
function clampInt(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
function qs(params: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}
async function getJson(path: string): Promise<unknown> {
  const res = await fetch(`${TAKOAPI_ORIGIN}${path}`, {
    headers: { accept: "application/json" },
  }).catch((e) => {
    throw new ToolError(`Could not reach TakoAPI (${TAKOAPI_ORIGIN}): ${String(e)}`);
  });
  const body = await res.text();
  if (!res.ok) throw new ToolError(`TakoAPI ${path} → HTTP ${res.status}: ${body.slice(0, 200)}`);
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

// ---- tools -----------------------------------------------------------------
export const TOOLS: McpTool[] = [
  {
    name: "search_agents",
    description:
      'Search the TakoAPI registry by keyword, category, protocol, or kind. Returns two kinds of entry: kind="HOSTED" agents, which can be run with invoke_agent through the TakoAPI gateway, and kind="PROJECT" open-source repositories, which are listed for discovery only and CANNOT be invoked. Pass kind="HOSTED" when the user wants something that actually runs; hosted agents are returned first either way.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Free-text search term (matches name & description)." },
        category: { type: "string", description: "Filter by category slug." },
        protocol: { type: "string", enum: ["A2A", "OPENAI_COMPAT", "MCP"], description: "Filter by protocol." },
        kind: {
          type: "string",
          enum: ["HOSTED", "PROJECT"],
          description:
            'HOSTED = invokable through the TakoAPI gateway. PROJECT = open-source repo, discovery only, not invokable. Omit to get both (hosted first).',
        },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max results (default 10)." },
      },
    },
    async invoke(args) {
      const limit = clampInt(args.limit, 10, 1, 50);
      const kind = str(args.kind)?.toUpperCase();
      const path = `/api/registry${qs({
        format: "json",
        q: str(args.query),
        category: str(args.category),
        protocol: str(args.protocol),
        kind: kind === "HOSTED" || kind === "PROJECT" ? kind : undefined,
        limit,
      })}`;
      const data = (await getJson(path)) as {
        agents?: unknown[];
        totalHosted?: number;
        totalProject?: number;
      };
      const agents = Array.isArray(data.agents) ? data.agents.slice(0, limit) : [];
      if (!agents.length) return "No agents found.";
      // The registry answers with the hosted rows first and reports the true totals,
      // so a truncated result is visible rather than looking like the whole catalog.
      const hasProject = agents.some((a) => (a as { kind?: string }).kind === "PROJECT");
      return JSON.stringify(
        {
          ...(hasProject ? { note: PROJECT_CAVEAT } : {}),
          count: agents.length,
          matching: { hosted: data.totalHosted, project: data.totalProject },
          agents,
        },
        null,
        2,
      );
    },
  },
  {
    name: "get_agent",
    description:
      'Get full details for one TakoAPI registry entry by slug — capabilities, protocols, endpoint, pricing, and advertised skills. Check `kind` in the result: a "PROJECT" entry is an open-source repo to self-host and cannot be invoked.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { slug: { type: "string", description: "The agent's slug (from search_agents)." } },
      required: ["slug"],
    },
    async invoke(args) {
      const slug = str(args.slug);
      if (!slug) throw new ToolError("`slug` is required.");
      try {
        const data = await getJson(`/api/agents/${encodeURIComponent(slug)}`);
        const kind = (data as { kind?: string } | null)?.kind;
        if (kind === "PROJECT") {
          return JSON.stringify({ ...(data as object), invokable: false, note: PROJECT_CAVEAT }, null, 2);
        }
        return JSON.stringify(data, null, 2);
      } catch (e) {
        if (e instanceof ToolError && /HTTP 404/.test(e.message)) {
          return `No agent found with slug "${slug}".`;
        }
        throw e;
      }
    },
  },
  {
    name: "search_skills",
    description:
      "Search the OpenClaw skills catalog for coding agents. With a query, full-text searches all skills; without one, returns curated top skills.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Free-text search term." },
        category: { type: "string", description: "Filter by category slug." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max results (default 10)." },
      },
    },
    async invoke(args) {
      const limit = clampInt(args.limit, 10, 1, 50);
      const query = str(args.query);
      if (query) {
        const data = (await getJson(
          `/api/skills/search${qs({ q: query, category: str(args.category), limit })}`,
        )) as { skills?: unknown[] };
        const skills = Array.isArray(data.skills) ? data.skills.slice(0, limit) : [];
        return skills.length ? JSON.stringify(skills, null, 2) : `No skills found for "${query}".`;
      }
      const data = await getJson(`/api/agent${qs({ format: "json" })}`);
      return JSON.stringify(data, null, 2);
    },
  },
  {
    name: "invoke_agent",
    description:
      'Invoke a TakoAPI agent through the unified gateway and return its reply. Works only on kind="HOSTED" registry entries — a kind="PROJECT" slug is an open-source repo with no endpoint and will fail. Requires the user\'s TakoAPI API key (sent as a Bearer token when registering this MCP server). Spends metered credits.',
    x402Description:
      ' Without a key, an agent priced per call can be paid in USDC with x402: the first call returns the terms, and repeating it with the payment in _meta["x402/payment"] runs the agent.',
    // Not read-only: it calls an external agent and may incur cost — clients should confirm.
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        slug: { type: "string", description: "The agent's slug (from search_agents)." },
        text: { type: "string", description: "The message/prompt to send the agent." },
      },
      required: ["slug", "text"],
    },
    async invoke(args, ctx) {
      const slug = str(args.slug);
      const text = str(args.text);
      if (!slug || !text) throw new ToolError("`slug` and `text` are both required.");
      const { token, x402 } = ctx;
      const needsKey = () =>
        new ToolError(
          `invoke_agent needs your TakoAPI key. Register this server with a header "Authorization: Bearer <TAKO_KEY>" — create a key at ${TAKOAPI_ORIGIN}/dashboard.`,
        );
      if (!token && !x402) throw needsKey();
      const paid = x402?.payment != null;
      // For when the gateway's own answer is missing. A client that hears only of a failure
      // starts over, gets asked for a payment again, and pays for the same call twice.
      const outcomeUnknown = paid
        ? "\nThe payment sent with this call may still go through. To find out, repeat the call with the same payment; do not make a new one."
        : "";
      const res = await fetch(`${TAKOAPI_ORIGIN}/v1/agents/${encodeURIComponent(slug)}/message`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...x402?.callerHeaders,
          ...(paid ? paymentHeaders(x402.payment) : {}),
        },
        body: JSON.stringify({ text }),
      }).catch((e) => {
        throw new ToolError(`Could not reach the TakoAPI gateway: ${String(e)}${outcomeUnknown}`);
      });
      const body = await res.text().catch((e) => {
        if (!paid) throw e;
        throw new ToolError(`The TakoAPI gateway's answer was cut off: ${String(e)}${outcomeUnknown}`);
      });
      if (res.status === 402 && x402) {
        const terms = paymentRequiredResult(res, body, paid);
        if (terms) return terms;
      }
      // Nothing to pay for: the agent is free, or not sold per call.
      if (res.status === 401 && !token) throw needsKey();
      if (res.status === 401) {
        throw new ToolError(`TakoAPI rejected the key (401). Create or copy a valid key at ${TAKOAPI_ORIGIN}/dashboard.`);
      }
      if (!res.ok) {
        // The gateway answers in JSON, and says itself what became of a payment.
        const fromGateway = res.headers.get("content-type")?.includes("json");
        throw new ToolError(`Gateway → HTTP ${res.status}: ${body.slice(0, 300)}${fromGateway ? "" : outcomeUnknown}`);
      }
      return x402 ? { content: [{ type: "text", text: body }], ...settlementMeta(res) } : body;
    },
  },
];
