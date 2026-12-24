import { routing } from "@/i18n/routing";

// The way back from a payment page. Providers return the buyer to an API route, which cannot
// tell what page they left from, so the language of that page travels along in the URL.

const BASE = process.env.NEXTAUTH_URL?.replace(/\/$/, "") || "https://takoapi.com";

/**
 * The locale if it is one that has a prefix. It passes through the browser, so it only ever
 * picks from our own list; anything else means English, which has no prefix.
 */
function prefixed(locale: string | null | undefined) {
  return routing.locales.find((l) => l === locale && l !== routing.defaultLocale);
}

/** The URL to give a provider, for a route below /api/billing/topup. */
export function returnUrl(route: string, params: Record<string, string>, locale?: string): string {
  const query = new URLSearchParams(params);
  const known = prefixed(locale);
  if (known) query.set("locale", known);
  return `${BASE}/api/billing/topup/${route}${query.size > 0 ? `?${query}` : ""}`;
}

/** Where that route sends the buyer. A pending payment is named, so the page can follow it. */
export function dashboardUrl(
  locale: string | null,
  status: "success" | "pending" | "error" | "cancel",
  intentId?: string
): string {
  const known = prefixed(locale);
  const query = new URLSearchParams({ topup: status, ...(intentId !== undefined && { intent: intentId }) });
  return `${BASE}${known ? `/${known}` : ""}/dashboard?${query}`;
}
