import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { relayClientIp } from "@/lib/clientIp";
import { cryptoAllowedFrom } from "@/lib/cryptoAvailability";

const from = (country?: string) =>
  cryptoAllowedFrom(new Headers(country === undefined ? {} : { "x-client-region": country }));

describe("cryptoAllowedFrom, with a proxy that names the country", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TAKO_COUNTRY_HEADER", "x-client-region");
    vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", undefined);
  });

  it("blocks mainland China by default, however the code is written", () => {
    expect(from("CN")).toBe(false);
    expect(from(" cn ")).toBe(false);
    expect(from("US")).toBe(true);
    expect(from("SG")).toBe(true);
  });

  it("treats an unknown location as blocked", () => {
    for (const value of [undefined, "", "ZZ", "XX", "T1", "US, CN"]) expect(from(value)).toBe(false);
  });

  it("takes a longer list from the environment", () => {
    vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", "CN, KP,ir");
    expect(["CN", "KP", "IR", "US"].map(from)).toEqual([false, false, false, true]);
  });
});

describe("cryptoAllowedFrom, by the caller's address", () => {
  const CHINA = "114.114.114.114";
  const USA = "8.8.8.8";
  const via = (forwardedFor?: string, more: Record<string, string> = {}) =>
    cryptoAllowedFrom(new Headers({ ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}), ...more }));

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret");
    vi.stubEnv("TAKO_COUNTRY_HEADER", undefined);
    vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", undefined);
    vi.stubEnv("TAKO_TRUSTED_PROXIES", undefined);
  });

  it("blocks mainland China over IPv4 and IPv6, and nowhere else", () => {
    expect([CHINA, "240e:45c::1", `::ffff:${CHINA}`].map((ip) => via(ip))).toEqual([false, false, false]);
    expect([USA, "2607:f8b0:4005:80a::200e", "202.45.84.58"].map((ip) => via(ip))).toEqual([true, true, true]);
  });

  it("goes by the address our proxy saw, not by one the caller sends", () => {
    expect(via(`${USA}, ${CHINA}`)).toBe(false);
    expect(via(`${CHINA}, ${USA}`)).toBe(true);
    expect(via(CHINA, { "x-real-ip": USA, "x-client-region": "US", "cf-ipcountry": "US" })).toBe(false);
  });

  it("blocks callers whose address says nothing", () => {
    for (const value of [undefined, "unknown", "10.0.0.1", "127.0.0.1", `${USA}, `]) expect(via(value)).toBe(false);
  });

  it("sees the person behind a call that our MCP server passes on", () => {
    const relayed = (ip: string) =>
      relayClientIp(new NextRequest("https://takoapi.example/mcp", { headers: { "x-forwarded-for": ip } }));
    expect(via(USA, relayed(CHINA))).toBe(false);
    expect(via(USA, relayed("8.8.4.4"))).toBe(true);
    // An unsigned claim changes nothing.
    expect(via(CHINA, { "x-tako-caller": `${USA} forged` })).toBe(false);
  });

  it("offers nothing when asked to block a country the table does not know, and says so once", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", "CN,KP");
    expect(via(USA)).toBe(false);
    expect(via(USA)).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ severity: "ERROR", event: "crypto_country_config" });
    log.mockRestore();
  });

  it("allows everybody in development, where addresses are local", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(via()).toBe(true);
    expect(via("127.0.0.1")).toBe(true);
  });
});
