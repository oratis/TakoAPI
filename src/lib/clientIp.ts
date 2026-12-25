import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

// Who is calling, as far as an address can say: what per-IP rate limits, request-log
// digests and view counts are keyed on, and what decides where crypto payment is offered.
//
// Proxies append to X-Forwarded-For, so it reads left to right from "whatever the caller
// sent" to "what our own infrastructure saw". Only the right-hand end can be trusted, and
// how far in from it the client stands depends on what is in front of the app:
//
//   Cloud Run alone, or a domain mapped to it     <anything>, CLIENT
//   Google external Application Load Balancer     <anything>, CLIENT, LOAD_BALANCER
//
// The second is documented (https://docs.cloud.google.com/load-balancing/docs/https). The
// first is not: Google's Cloud Run pages do not mention the header, so it rests on what
// Cloud Run is seen to do.

type WithHeaders = { headers: Headers };

/**
 * TAKO_TRUSTED_PROXIES: how many entries from the right the client's address is. 1 is
 * Cloud Run alone; set 2 when a load balancer is put in front.
 *
 * Too low is safe but coarse: everybody shares the load balancer's address. Too high hands
 * the choice back to the caller, and so does 2 while the service can still be reached
 * around the load balancer, so restrict the ingress first. Anything unusable means 1.
 */
function trustedProxies(): number {
  const n = Number(process.env.TAKO_TRUSTED_PROXIES);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * The address in the form callers are told apart by, or null when it is not one. IPv6 is cut
 * to its /64, the least a single customer is given: by full address, one host has 2^64 of
 * them to rotate through.
 */
function callerAddress(raw: string): string | null {
  const ip = raw.trim().replace(/%.*$/, ""); // A link-local address may name its interface.
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return null;

  // URL gives the one canonical spelling, in which at most one "::" is left to expand.
  const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];

  // IPv4 as a dual-stack socket reports it (::ffff:127.0.0.1). As a /64 it would be one
  // bucket for all of IPv4.
  if (groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return groups
      .slice(6)
      .map((group) => parseInt(group, 16))
      .flatMap((n) => [n >> 8, n & 255])
      .join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * The caller's address, which the caller cannot choose: an IPv4 address or an IPv6 /64.
 *
 * "anon" when there is none to trust: no header, fewer entries than there are proxies, or
 * something that is not an address. There is no falling back to another entry or header, as
 * those are the caller's own words. In local development Next fills in the socket's address.
 *
 * Good for limiting, counting and telling a country, not for identifying: many people can
 * share one address, and one person can have many.
 */
export function extractClientIp(req: WithHeaders): string {
  const relayed = verifyRelayed(req.headers.get(RELAY_HEADER));
  if (relayed) return relayed;
  const chain = req.headers.get("x-forwarded-for")?.split(",") ?? [];
  return callerAddress(chain.at(-trustedProxies()) ?? "") ?? "anon";
}

// The MCP server calls our own gateway over the public URL, where the proxy truthfully
// reports our server as the client. To pass on who is really calling it signs the address,
// since a plain header would be one that anybody can send.
const RELAY_HEADER = "x-tako-caller";

function sign(address: string): string | null {
  const secret = process.env.NEXTAUTH_SECRET;
  return secret ? createHmac("sha256", secret).update(`tako-caller:${address}`).digest("base64url") : null;
}

/** Headers that make `extractClientIp` on our own server see the caller of `req`. Never send them elsewhere. */
export function relayClientIp(req: WithHeaders): Record<string, string> {
  const address = extractClientIp(req);
  const signature = sign(address);
  return signature ? { [RELAY_HEADER]: `${address} ${signature}` } : {};
}

function verifyRelayed(value: string | null): string | null {
  const [address, signature] = value?.split(" ") ?? [];
  const expected = address && signature && sign(address);
  if (!expected) return null;
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted) ? address : null;
}
