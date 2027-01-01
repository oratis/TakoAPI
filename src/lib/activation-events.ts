// Do not send messages, keys, account identifiers, URLs or free-form labels.
// The signed-in funnel itself is measured from the database, never from GA.
export const CONSENT_KEY = "tako.analytics-consent";
export type EntryPoint = "home" | "docs" | "agent_submitted" | "skill_submitted" | "profile" | "project" | "agent" | "header" | "dashboard" | "catalog" | "pricing" | "playground" | "model";
type Event = "activation_cta" | "sign_up" | "dashboard_ready" | "api_key_created" | "sample_copied"
  | "api_key_error" | "gateway_submit" | "gateway_completed" | "gateway_pending" | "gateway_failed";

export function trackActivation(event: Event, entry?: EntryPoint) {
  if (typeof window === "undefined") return;
  try {
    if (window.localStorage.getItem(CONSENT_KEY) !== "granted") return;
    const analytics = window as Window & { gtag?: (type: string, name: Event, params: object) => void };
    analytics.gtag?.("event", event, entry ? { entry_point: entry } : {});
  } catch {
    // Disabled storage or a blocked analytics script must not interrupt a call.
  }
}
