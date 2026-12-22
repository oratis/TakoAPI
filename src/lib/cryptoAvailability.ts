// Where crypto payments may be offered. See docs/09-web3-crypto-payments.md §7: they are
// switched off for mainland China, by location and never by UI language.
//
// The app cannot tell where a request comes from; only the proxy in front of it can, in a
// header it sets itself. TAKO_COUNTRY_HEADER names that header (for a Google Cloud load
// balancer, a custom request header with the value {client_region}). The proxy must
// overwrite whatever the client sent, and the service must not be reachable around it, or
// the header is just the caller's own claim.

const DEFAULT_BLOCKED = "CN";

function blockedCountries(): Set<string> {
  const list = process.env.TAKO_CRYPTO_BLOCKED_COUNTRIES || DEFAULT_BLOCKED;
  return new Set(
    list
      .split(",")
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean)
  );
}

/**
 * Whether crypto payment may be offered to, or accepted from, this caller.
 *
 * Unknown means no in production: with no header configured, or a value that is not a
 * country code, there is nothing to show the caller is outside a blocked country. In
 * development there is no proxy, so an unconfigured header allows.
 */
export function cryptoAllowedFrom(headers: Headers): boolean {
  const name = process.env.TAKO_COUNTRY_HEADER;
  if (!name) return process.env.NODE_ENV !== "production";
  const country = headers.get(name)?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{2}$/.test(country) || country === "ZZ" || country === "XX") return false;
  return !blockedCountries().has(country);
}
