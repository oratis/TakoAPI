export type AgentChoice = {
  slug: string;
  name: string;
  securitySchemes?: Record<string, { type?: string } | null> | null;
};

// Only recommend an agent that is still in the healthy, free A2A list and
// doesn't advertise a separate credential requirement. Keep all manual choices.
export function starterAgent(agents: AgentChoice[]) {
  const candidates = agents.filter((agent) => {
    const schemes = Object.values(agent.securitySchemes ?? {});
    return !schemes.length || schemes.some((scheme) => scheme?.type === "none");
  });
  return candidates.find((agent) => agent.slug === "agentsearch") ?? candidates[0];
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
