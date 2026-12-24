import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractClientIp, relayClientIp } from "@/lib/clientIp";

const CLIENT = "203.0.113.7";
const FORGED = "192.0.2.77";
const LOAD_BALANCER = "198.51.100.9";

const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) }) as unknown as NextRequest;
const ipOf = (forwardedFor: string) => extractClientIp(req({ "x-forwarded-for": forwardedFor }));

beforeEach(() => {
  vi.stubEnv("TAKO_TRUSTED_PROXIES", undefined);
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret");
});

describe("extractClientIp on Cloud Run alone", () => {
  it.each([
    ["nothing forged", CLIENT],
    ["one forged entry", `${FORGED}, ${CLIENT}`],
    ["several forged entries", `${FORGED}, 10.0.0.1,::1, ${CLIENT}`],
    ["no space after the comma", `${FORGED},${CLIENT}`],
    ["forged entries that are not addresses", `", unknown,,<script>, ${CLIENT}`],
  ])("takes the entry the proxy added: %s", (_what, header) => {
    expect(ipOf(header)).toBe(CLIENT);
  });

  it.each(["", " ", "unknown", "203.0.113", "203.0.113.256", "203.0.113.7:443", "2001:db8::1::2", "[2001:db8::1]", `${CLIENT},`])(
    "does not take %j for an address, nor look further left for one",
    (last) => {
      expect(ipOf(last)).toBe("anon");
      expect(ipOf(`${FORGED}, ${last}`)).toBe("anon");
    }
  );

  it("is anon without the header, whatever else the caller sends", () => {
    expect(extractClientIp(req({}))).toBe("anon");
    expect(extractClientIp(req({ "x-real-ip": FORGED, forwarded: `for=${FORGED}` }))).toBe("anon");
  });
});

describe("extractClientIp with IPv6", () => {
  it.each([
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"],
    ["2001:db8:1:3::1", "2001:db8:1:3::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%en0", "fe80:0:0:0::/64"],
  ])("groups %s by its /64", (address, group) => {
    expect(ipOf(`${FORGED}, ${address}`)).toBe(group);
  });

  it.each(["::ffff:203.0.113.7", "::ffff:cb00:7107", "0:0:0:0:0:FFFF:203.0.113.7"])(
    "reads %s as the IPv4 address it is",
    (address) => {
      expect(ipOf(address)).toBe(CLIENT);
    }
  );
});

describe("extractClientIp behind a load balancer (TAKO_TRUSTED_PROXIES=2)", () => {
  beforeEach(() => vi.stubEnv("TAKO_TRUSTED_PROXIES", "2"));

  it.each([
    ["nothing forged", `${CLIENT},${LOAD_BALANCER}`],
    ["one forged entry", `${FORGED},${CLIENT},${LOAD_BALANCER}`],
    ["several forged entries", `${FORGED}, 10.0.0.1, ${CLIENT},${LOAD_BALANCER}`],
  ])("takes the entry before the load balancer's own: %s", (_what, header) => {
    expect(ipOf(header)).toBe(CLIENT);
  });

  it("groups IPv6", () => {
    expect(ipOf(`${FORGED},2001:db8:1:2::1,${LOAD_BALANCER}`)).toBe("2001:db8:1:2::/64");
  });

  it("is anon when the request did not come through both proxies", () => {
    expect(ipOf(CLIENT)).toBe("anon");
  });
});

it.each(["", "0", "-1", "1.5", "two"])("goes by one trusted proxy when TAKO_TRUSTED_PROXIES is %j", (value) => {
  vi.stubEnv("TAKO_TRUSTED_PROXIES", value);
  expect(ipOf(`${FORGED}, ${CLIENT}`)).toBe(CLIENT);
});

describe("relayClientIp", () => {
  const PROXY_SAW = { "x-forwarded-for": "198.51.100.1" };

  it.each([
    [CLIENT, CLIENT],
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
  ])("passes %s on to our own server", (address, expected) => {
    const relayed = relayClientIp(req({ "x-forwarded-for": `${FORGED}, ${address}` }));
    expect(extractClientIp(req({ ...PROXY_SAW, ...relayed }))).toBe(expected);
  });

  it("is ignored unless we signed it", () => {
    const { "x-tako-caller": ours } = relayClientIp(req({ "x-forwarded-for": CLIENT }));
    const [, signature] = ours.split(" ");
    for (const forged of [FORGED, `${FORGED} `, `${FORGED} x`, `${FORGED} ${signature}`, `${ours.slice(0, -2)}`]) {
      expect(extractClientIp(req({ ...PROXY_SAW, "x-tako-caller": forged }))).toBe("198.51.100.1");
    }
    vi.stubEnv("NEXTAUTH_SECRET", "another-secret");
    expect(extractClientIp(req({ ...PROXY_SAW, "x-tako-caller": ours }))).toBe("198.51.100.1");
  });

  it("neither sends nor accepts anything without a secret", () => {
    const signed = relayClientIp(req({ "x-forwarded-for": CLIENT }));
    vi.stubEnv("NEXTAUTH_SECRET", "");
    expect(relayClientIp(req({ "x-forwarded-for": CLIENT }))).toEqual({});
    expect(extractClientIp(req({ ...PROXY_SAW, ...signed }))).toBe("198.51.100.1");
  });
});
