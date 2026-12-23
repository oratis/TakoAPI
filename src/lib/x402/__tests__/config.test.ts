import { getDefaultAsset } from "@x402/evm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { X402_NETWORKS, x402Config, x402ConfigFor, x402Offer, x402PriceUsd } from "@/lib/x402/config";
import { PAY_TO } from "./support";

const MAINNET = "eip155:8453";
const CDP = { CDP_API_KEY_ID: "key-id", CDP_API_KEY_SECRET: "secret" };
const env = (values: Record<string, string | undefined>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};

beforeEach(() => {
  env({
    X402_ENABLED: "true",
    X402_PAY_TO: PAY_TO,
    X402_NETWORK: undefined,
    X402_FACILITATOR_URL: undefined,
    CDP_API_KEY_ID: undefined,
    CDP_API_KEY_SECRET: undefined,
    TAKO_COUNTRY_HEADER: undefined,
    TAKO_CRYPTO_BLOCKED_COUNTRIES: undefined,
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

it.each(X402_NETWORKS)("$id names the USDC contract the official package knows", ({ id, usdc }) => {
  expect(getDefaultAsset(id)).toMatchObject({ asset: usdc.address, name: usdc.name, version: usdc.version, decimals: 6 });
});

describe("x402Config", () => {
  it("defaults to the test network and its public facilitator outside production", () => {
    expect(x402Config()).toMatchObject({
      network: { id: "eip155:84532" },
      facilitator: { url: "https://x402.org/facilitator", cdp: null },
    });
  });

  it("uses CDP, with credentials, as soon as there are any", () => {
    const cdp = { url: "https://api.cdp.coinbase.com/platform/v2/x402", cdp: { keyId: "key-id", keySecret: "secret" } };
    env(CDP);
    expect(x402Config()?.facilitator).toEqual(cdp);
    env({ X402_NETWORK: MAINNET });
    expect(x402Config()?.facilitator).toEqual(cdp);
  });

  it("never sends the CDP credentials to an overridden facilitator", () => {
    env({ ...CDP, X402_FACILITATOR_URL: "http://localhost:4022/" });
    expect(x402Config()?.facilitator).toEqual({ url: "http://localhost:4022", cdp: null });
  });

  it.each([
    ["the flag is missing", { X402_ENABLED: undefined }],
    ["the flag is anything but on", { X402_ENABLED: "no" }],
    ["mainnet has no CDP credentials", { X402_NETWORK: MAINNET }],
    ["mainnet has half of them", { X402_NETWORK: MAINNET, CDP_API_KEY_ID: "key-id" }],
    ["mainnet has a facilitator override", { X402_NETWORK: MAINNET, ...CDP, X402_FACILITATOR_URL: "http://localhost:4022" }],
    ["the network is not one we know", { X402_NETWORK: "eip155:1" }],
    ["production does not say which network", { NODE_ENV: "production" }],
    ["production leaves the network blank", { NODE_ENV: "production", X402_NETWORK: " ", ...CDP }],
    ["the address is missing", { X402_PAY_TO: undefined }],
    ["the address is too short", { X402_PAY_TO: PAY_TO.slice(0, -1) }],
    ["the address fails its checksum", { X402_PAY_TO: PAY_TO.replace("Bc6", "bC6") }],
    ["the address is zero", { X402_PAY_TO: `0x${"0".repeat(40)}` }],
  ])("is null when %s", (_name, values) => {
    env(values);
    expect(x402Config()).toBeNull();
  });

  it.each([
    ["the test network, for a staging service", "eip155:84532"],
    ["mainnet", MAINNET],
  ])("takes %s in production when it is named", (_name, id) => {
    env({ NODE_ENV: "production", X402_NETWORK: id, ...CDP });
    expect(x402Config()?.network.id).toBe(id);
  });

  it("applies the region gate to each caller", () => {
    env({ TAKO_COUNTRY_HEADER: "x-country" });
    const from = (country?: string) => x402ConfigFor(new Headers(country ? { "x-country": country } : {}));
    expect(from("DE")).not.toBeNull();
    expect(from("CN")).toBeNull();
    expect(from()).toBeNull();
  });
});

describe("prices", () => {
  const agent = { id: "a", slug: "demo", endpointUrl: "https://agent.example", pricingModel: "PER_CALL" as const };

  it.each([
    ["0.02", "20000"],
    ["0.07", "70000"],
    ["0.123456", "123456"],
    ["0.29", "290000"], // 0.29 * 1e6 is 289999.99999999994 in floating point
    ["1.000000", "1000000"],
  ])("asks exactly $%s", (unitPriceUsd, amount) => {
    const offer = x402Offer(x402Config()!, { ...agent, unitPriceUsd }, "message")!;
    expect(offer.requirements.amount).toBe(amount);
  });

  it.each([
    ["0.019999", "PER_CALL"],
    ["1.000001", "PER_CALL"],
    ["-0.05", "PER_CALL"],
    [null, "PER_CALL"],
    ["0.05", "FREE"],
    ["0.05", "PER_TOKEN"],
  ] as const)("does not sell %s %s", (unitPriceUsd, pricingModel) => {
    expect(x402PriceUsd({ ...agent, pricingModel, unitPriceUsd })).toBeNull();
  });
});
