import { BlockList, isIP } from "node:net";
import table from "./cn-ranges.json";

// Which country an address was allocated to, from a table that ships with the app, so no
// visitor's address is sent to anybody. scripts/update-cn-ranges.mjs makes the table.
//
// It knows mainland China and nothing else. The answer is where the address is registered:
// a VPN, or a Chinese company's servers abroad, will look like somewhere else.

/** The countries this can recognise. Whether an address is in any other one it cannot say. */
export const KNOWN_COUNTRIES: ReadonlySet<string> = new Set(table.countries);

type Family = "ipv4" | "ipv6";

// Addresses that say nothing about where somebody is: private and reserved ones, and IPv6
// that is a wrapper around an IPv4 address elsewhere (Teredo, 6to4).
const NOWHERE: Record<Family, string[]> = {
  ipv4: [
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.0.2.0/24",
    "192.88.99.0/24",
    "192.168.0.0/16",
    "198.18.0.0/15",
    "198.51.100.0/24",
    "203.0.113.0/24",
    "224.0.0.0/3",
  ],
  ipv6: [
    // Everything but 2000::/3, the only part of IPv6 given out for use on the internet.
    "::/3",
    "4000::/2",
    "8000::/1",
    "2001::/32",
    "2001:db8::/32",
    "2002::/16",
  ],
};

function blockList(prefixes: string[], family: Family): BlockList {
  const list = new BlockList();
  for (const prefix of prefixes) {
    const [address, bits] = prefix.split("/");
    list.addSubnet(address, Number(bits), family);
  }
  return list;
}

// One pair per family: a BlockList also compares an IPv4 address with its IPv6 prefixes, as
// ::ffff:a.b.c.d, and "::/3" would then match all of IPv4.
type Lists = { nowhere: BlockList; china: BlockList };
const lists: Partial<Record<Family, Lists>> = {};

/**
 * "CN", "other" for a public address outside it, or null when the address says nothing.
 * Takes what `extractClientIp` returns: an IPv4 address, an IPv6 /64, or "anon".
 */
export function countryOfAddress(address: string): "CN" | "other" | null {
  const ip = address.replace(/\/64$/, "");
  const version = isIP(ip);
  if (!version) return null;
  const family = version === 4 ? "ipv4" : "ipv6";
  const { nowhere, china } = (lists[family] ??= {
    nowhere: blockList(NOWHERE[family], family),
    china: blockList(table[family], family),
  });
  if (nowhere.check(ip, family)) return null;
  return china.check(ip, family) ? "CN" : "other";
}
