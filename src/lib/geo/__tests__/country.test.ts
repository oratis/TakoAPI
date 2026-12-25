import { describe, expect, it } from "vitest";
import { countryOfAddress, KNOWN_COUNTRIES } from "@/lib/geo/country";
import table from "@/lib/geo/cn-ranges.json";

describe("countryOfAddress", () => {
  it.each([
    ["China Telecom", "114.114.114.114"],
    ["CNNIC", "1.2.4.8"],
    ["China Mobile", "211.136.192.6"],
    ["China Unicom", "123.125.81.6"],
    ["CERNET over IPv6", "2001:da8:0:1::/64"],
    ["China Telecom over IPv6", "240e:45c:1:2::/64"],
    ["China Mobile over IPv6", "2409:8000:1:2::/64"],
    ["China Unicom over IPv6", "2408:8000:1:2::/64"],
  ])("recognises %s (%s)", (_who, address) => {
    expect(countryOfAddress(address)).toBe("CN");
  });

  it.each([
    ["the United States", "8.8.8.8"],
    ["the United States over IPv6", "2607:f8b0:4005:80a::/64"],
    ["Germany over IPv6", "2a01:4f8:1:2::/64"],
    ["Hong Kong", "202.45.84.58"],
    ["Taiwan", "168.95.1.1"],
    ["Macau", "202.175.3.3"],
    ["Singapore", "165.21.83.88"],
    ["Japan, next to a Chinese block", "1.0.16.1"],
  ])("does not take %s for it (%s)", (_where, address) => {
    expect(countryOfAddress(address)).toBe("other");
  });

  it("gets both ends of a block right", () => {
    // 1.0.8.0/21 is China's, and so is what comes before it up to 1.0.4.0, which is Australia's.
    expect(table.ipv4).toContain("1.0.8.0/21");
    expect(["1.0.7.255", "1.0.8.0", "1.0.15.255", "1.0.16.0"].map(countryOfAddress)).toEqual([
      "other",
      "CN",
      "CN",
      "other",
    ]);
  });

  it.each([
    "anon",
    "",
    "not-an-address",
    "127.0.0.1",
    "10.1.2.3",
    "100.64.0.1",
    "169.254.169.126",
    "192.168.1.1",
    "203.0.113.7",
    "255.255.255.255",
    "::1",
    "0:0:0:0::/64",
    "fe80:0:0:0::/64",
    "fd00:1:2:3::/64",
    "64:ff9b:0:0::/64",
    "2001:0:4136:e378::/64",
    "2001:db8:1:2::/64",
    "2002:7272:7272:0::/64",
  ])("says nothing about %s", (address) => {
    expect(countryOfAddress(address)).toBeNull();
  });

  it("ships a whole table", () => {
    // Whatever is missing from it is treated as outside China, so a cut-off one must not pass.
    expect(table.ipv4.length).toBeGreaterThan(5000);
    expect(table.ipv6.length).toBeGreaterThan(1500);
    expect([...KNOWN_COUNTRIES]).toEqual(["CN"]);
  });
});
