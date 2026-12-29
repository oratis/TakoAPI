// Only ever redirect back to a same-origin path after sign-in. An absolute URL,
// a protocol-relative "//evil.com", or anything that isn't a plain path is
// replaced by the home page — the classic open-redirect guard.
export function safeCallbackUrl(raw: string | null | undefined, fallback = "/"): string {
  if (!raw) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  // Auth pages themselves are never a useful destination.
  if (/^\/(?:[a-z]{2}\/)?auth\//.test(raw)) return fallback;
  return raw;
}

// Sign-in may return to the home page. A new developer landing there would
// lose the next step, so only sign-up defaults to the dashboard. Keep explicit
// destinations such as a submission form, with their query string and hash.
export function signUpCallbackUrl(raw: string | null | undefined): string {
  const callback = safeCallbackUrl(raw, "/dashboard");
  return /^\/(?:[a-z]{2}\/?)?(?:[?#]|$)/.test(callback) ? "/dashboard" : callback;
}

// While the session is loading the dashboard works for either outcome.
export function apiKeyHref(status: "loading" | "authenticated" | "unauthenticated") {
  return status === "unauthenticated"
    ? { pathname: "/auth/signup", query: { callbackUrl: "/dashboard" } } as const
    : "/dashboard";
}
