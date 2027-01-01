import type { AgentTarget, Target } from "@/lib/gateway/target";

export type AgentChoice = {
  slug: string;
  name: string;
  securitySchemes?: Record<string, { type?: string } | null> | null;
};

// The catalog checks credential requirements when computing whether a target is runnable.
export function starterAgent(agents: AgentChoice[]) {
  const candidates = agents.filter((agent) => {
    const schemes = Object.values(agent.securitySchemes ?? {});
    return !schemes.length || schemes.some((scheme) => scheme?.type === "none");
  });
  return candidates.find((agent) => agent.slug === "agentsearch") ?? candidates[0];
}

export function trialOptions(items: Target[], selected: string | null) {
  const agents = items.filter(
    (item): item is AgentTarget => item.kind === "agent" && item.runnable && item.price.unit === "free"
  );
  // Only an untouched form may pick a default. A vanished choice needs a new explicit selection.
  const slug = selected ?? starterAgent(agents)?.slug;
  return { agents, target: agents.find((agent) => agent.slug === slug) };
}

export function starterPrompt(slug: string) {
  return slug === "agentsearch" ? "Find three agents for document translation." : "Hello";
}

export type CallOutcome = "completed" | "pending" | "failed";

// Both spellings appear on the wire. The usage aggregates use these lists too.
function spellings(...states: string[]) {
  return states.flatMap((state) => [state, `task_state_${state.replaceAll("-", "_")}`]);
}
export const completedStates = spellings("completed");
export const pendingStates = spellings("submitted", "working", "input-required", "auth-required");

// An accepted task can be billable while still in progress. Onboarding only
// finishes after a completed task or a plain A2A Message (no task state).
export function callOutcome({ status, errorCode, taskState }: {
  status: number;
  errorCode?: string | null;
  taskState?: string | null;
}): CallOutcome {
  if (status < 200 || status >= 300 || errorCode != null) return "failed";
  const state = taskState?.trim().toLowerCase();
  if (state == null || completedStates.includes(state)) return status === 202 ? "pending" : "completed";
  return pendingStates.includes(state) ? "pending" : "failed";
}
