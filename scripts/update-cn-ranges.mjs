#!/usr/bin/env node
// Regenerates src/lib/geo/cn-ranges.json, the addresses allocated to mainland China, from
// APNIC's public allocation table. src/lib/cryptoAvailability.ts uses it to decide where
// crypto payment may be offered. Run it every few months, review the diff, and deploy.
//
//   node scripts/update-cn-ranges.mjs          # download the current table
//   node scripts/update-cn-ranges.mjs <file>   # use a copy already downloaded
//
// Format: https://www.apnic.net/about-apnic/corporate-documents/documents/resource-guidelines/rir-statistics-exchange-format/
// APNIC allows free use and gives no guarantee: the table says who an address was allocated
// to, which is usually, but not always, where it is used. Hong Kong, Macau and Taiwan have
// codes of their own (HK, MO, TW) and are not included.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const SOURCE = "https://ftp.apnic.net/stats/apnic/delegated-apnic-latest";
const TARGET = new URL("../src/lib/geo/cn-ranges.json", import.meta.url);
// Far below what China holds (over 8,000 and 2,000 records in 2026). A cut-off or changed
// file must not quietly shrink the list, since whatever is missing from it counts as allowed.
const MIN_RECORDS = { ipv4: 7000, ipv6: 1500 };

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

async function readTable(file) {
  if (file) return readFileSync(file, "utf8");
  const [text, checksum] = await Promise.all([download(SOURCE), download(`${SOURCE}.md5`)]);
  const md5 = createHash("md5").update(text).digest("hex");
  if (!checksum.includes(md5)) throw new Error("The table does not match its checksum; try again");
  return text;
}

const ipv4ToBig = (ip) => ip.split(".").reduce((n, octet) => (n << 8n) | BigInt(octet), 0n);
const bigToIpv4 = (n) => [24n, 16n, 8n, 0n].map((s) => (n >> s) & 255n).join(".");

function ipv6ToBig(ip) {
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  return groups.reduce((n, group) => (n << 16n) | BigInt(`0x${group}`), 0n);
}
function bigToIpv6(n) {
  const groups = Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - i * 16)) & 0xffffn).toString(16));
  // Allocations end in zeros, so the shortest form is the leading groups and "::".
  while (groups.at(-1) === "0") groups.pop();
  return groups.length === 8 ? groups.join(":") : `${groups.join(":")}::`;
}

/** Neighbouring ranges merged, then cut into the fewest prefixes that cover exactly them. */
function toPrefixes(ranges, bits, format) {
  const merged = [];
  for (const [start, end] of ranges.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = end > last[1] ? end : last[1];
    else merged.push([start, end]);
  }
  const prefixes = [];
  for (let [start, end] of merged) {
    while (start < end) {
      let size = start === 0n ? 1n << BigInt(bits) : start & -start; // Largest block aligned here.
      while (start + size > end) size >>= 1n;
      prefixes.push(`${format(start)}/${bits - (size.toString(2).length - 1)}`);
      start += size;
    }
  }
  return prefixes;
}

const lines = (await readTable(process.argv[2])).split("\n").filter((line) => line && !line.startsWith("#"));
// Header: version|registry|serial|records|startdate|enddate|UTCoffset
const [, registry, serial, declared] = lines[0].split("|");
if (registry !== "apnic" || !/^\d{8}$/.test(serial)) throw new Error("Not an APNIC allocation table");
const records = lines.slice(1).map((line) => line.split("|")).filter((r) => r[5] !== "summary");
if (records.length !== Number(declared)) {
  throw new Error(`The table should have ${declared} records and has ${records.length}`);
}

// registry|cc|type|start|value|date|status, where value is a number of addresses for IPv4
// and a prefix length for IPv6.
const ranges = { ipv4: [], ipv6: [] };
for (const [, cc, type, start, value] of records) {
  if (cc !== "CN" || !(type in ranges)) continue;
  const from = type === "ipv4" ? ipv4ToBig(start) : ipv6ToBig(start);
  const size = type === "ipv4" ? BigInt(value) : 1n << BigInt(128 - Number(value));
  ranges[type].push([from, from + size]);
}
for (const [type, min] of Object.entries(MIN_RECORDS)) {
  if (ranges[type].length < min) throw new Error(`Only ${ranges[type].length} ${type} records for CN; expected at least ${min}`);
}

const table = {
  source: SOURCE,
  date: serial.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"),
  countries: ["CN"],
  ipv4: toPrefixes(ranges.ipv4, 32, bigToIpv4),
  ipv6: toPrefixes(ranges.ipv6, 128, bigToIpv6),
};
writeFileSync(TARGET, `${JSON.stringify(table, null, 1)}\n`);
console.log(`${table.date}: ${table.ipv4.length} IPv4 and ${table.ipv6.length} IPv6 prefixes from ${ranges.ipv4.length} and ${ranges.ipv6.length} records`);
