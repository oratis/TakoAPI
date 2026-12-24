import { beforeEach, describe, expect, it, vi } from "vitest";
import { cryptoAllowedFrom } from "@/lib/cryptoAvailability";

const from = (country?: string) =>
  cryptoAllowedFrom(new Headers(country === undefined ? {} : { "x-client-region": country }));

describe("cryptoAllowedFrom", () => {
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

  it("is off in production until the header is configured, and on in development", () => {
    vi.stubEnv("TAKO_COUNTRY_HEADER", undefined);
    expect(from("US")).toBe(false);
    vi.stubEnv("NODE_ENV", "development");
    expect(from()).toBe(true);
  });

  it("takes a longer list from the environment", () => {
    vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", "CN, KP,ir");
    expect(["CN", "KP", "IR", "US"].map(from)).toEqual([false, false, false, true]);
  });
});
