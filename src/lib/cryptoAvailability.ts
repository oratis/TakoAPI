import { extractClientIp } from "@/lib/clientIp";
import { countryOfAddress, KNOWN_COUNTRIES } from "@/lib/geo/country";

// Where crypto payments may be offered. See docs/09-web3-crypto-payments.md §7: they are
// switched off for mainland China, by location and never by UI language.
//
// The location comes from the caller's address as our own infrastructure saw it, looked up
// in a table that ships with the app. That needs no proxy, but the table only knows the
// countries in KNOWN_COUNTRIES.
//
// A proxy that can tell the country may be used instead: TAKO_COUNTRY_HEADER names the
// header it puts it in (for a Google Cloud load balancer, a custom request header with the
// value {client_region}). The proxy must overwrite whatever the client sent, and the
// service must not be reachable around it, or the header is just the caller's own claim.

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

let reported = false;
function reportUnknownCountries(countries: string[]): void {
  if (reported) return;
  reported = true;
  const message =
    `crypto payment is not offered to anyone: the address table cannot recognise ${countries.join(", ")}` +
    " from TAKO_CRYPTO_BLOCKED_COUNTRIES";
  console.log(JSON.stringify({ severity: "ERROR", event: "crypto_country_config", message }));
}

/**
 * Whether crypto payment may be offered to, or accepted from, this caller.
 *
 * Unknown means no in production: with an address or a header value that does not say where
 * the caller is, there is nothing to show they are outside a blocked country. In development
 * callers have a local address, so without a header everybody is allowed.
 */
export function cryptoAllowedFrom(headers: Headers): boolean {
  const blocked = blockedCountries();

  const name = process.env.TAKO_COUNTRY_HEADER;
  if (name) {
    const country = headers.get(name)?.trim().toUpperCase() ?? "";
    if (!/^[A-Z]{2}$/.test(country) || country === "ZZ" || country === "XX") return false;
    return !blocked.has(country);
  }
  if (process.env.NODE_ENV !== "production") return true;

  // Somebody asked for a country to be blocked and we cannot tell who is in it.
  const unrecognisable = [...blocked].filter((country) => !KNOWN_COUNTRIES.has(country));
  if (unrecognisable.length > 0) {
    reportUnknownCountries(unrecognisable);
    return false;
  }
  const country = countryOfAddress(extractClientIp({ headers }));
  return country !== null && !blocked.has(country);
}
