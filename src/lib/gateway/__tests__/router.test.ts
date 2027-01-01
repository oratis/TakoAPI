import { expect, it, vi } from "vitest";
import { cuddlerTransport, installedRoutes, relayBindings } from "../router";
import { relayCandidate } from "../openrouter";

it("preserves the Cuddler direct/relay distinction and pins the approved endpoint", () => {
  vi.stubEnv(
    "TAKO_CUDDLER_ROUTES",
    JSON.stringify({
      "openai:text": { region: "us" },
      "openai/text": { region: "us", provider: "openai" },
      "abc/text:free": { region: "us", provider: "abc" },
      "unknown:text": { region: "us" },
    })
  );
  vi.stubEnv("OPENROUTER_API_KEY", "relay-example");
  vi.stubEnv("OPENAI_API_KEY", "direct-example");
  expect(cuddlerTransport("openai:text", "us")).toMatchObject({
    model: "text",
    headers: { Authorization: "Bearer direct-example" },
  });
  expect(cuddlerTransport("openai/text", "us")).toMatchObject({
    url: "https://us.openrouter.ai/api/v1/chat/completions",
    model: "openai/text",
    headers: { Authorization: "Bearer relay-example" },
    policy: { provider: { only: ["openai"], require_parameters: true, allow_fallbacks: false } },
  });
  expect(cuddlerTransport("abc/text:free", "us")?.model).toBe("abc/text:free");
  expect(cuddlerTransport("unknown:text", "us")).toBeNull();
  expect(cuddlerTransport("openai/text", "eu")).toBeNull();
  expect(relayBindings().get("openai/text")).toEqual({ provider: "openai", region: "us" });
  expect(relayBindings().get("openai:text")).toBeUndefined();
  vi.stubEnv("OPENROUTER_API_KEY", undefined);
  expect(cuddlerTransport("openai/text", "us")).toBeNull();
});
it("lists bound direct and hosted routes without accessing the network or disclosing transports", () => {
  vi.stubEnv(
    "TAKO_CUDDLER_ROUTES",
    JSON.stringify({
      "selfhost:local": { region: "local" },
      "openai:x": { region: "us" },
      "vendor/free:free": { region: "eu", provider: "vendor" },
      "missing:id": { region: "eu" },
      "unknown/relay": { region: "global" },
    })
  );
  vi.stubEnv("OPENAI_API_KEY", "direct-example");
  vi.stubEnv("OPENROUTER_API_KEY", "relay-example");
  vi.stubEnv("SELFHOST_INFERENCE_BASE_URL", "https://private.example/v1");
  vi.stubEnv("SELFHOST_INFERENCE_KEY", "self-example");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(installedRoutes()).toEqual([
    { id: "openai:x", region: "us" },
    { id: "selfhost:local", region: "local" },
    { id: "vendor/free:free", region: "eu", provider: "vendor" },
  ]);
  expect(cuddlerTransport("selfhost:local", "local")).toEqual({
    url: "https://private.example/v1/chat/completions",
    model: "local",
    headers: { Authorization: "Bearer self-example" },
  });
  vi.stubEnv("SELFHOST_INFERENCE_KEY", undefined);
  expect(installedRoutes().some((r) => r.id.startsWith("selfhost:"))).toBe(false);
  vi.stubEnv("TAKO_CUDDLER_ROUTES", "{");
  expect(installedRoutes()).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});
it("imports token rates from the authenticated catalog without hidden rounding", () => {
  const item = {
    id: "example/text",
    name: "Example",
    pricing: { prompt: "1.5e-7", completion: "0.0000006" },
    context_length: 128000,
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    supported_parameters: ["max_tokens"],
  };
  expect(relayCandidate(item)).toMatchObject({ input: "0.150000", output: "0.600000" });
  expect(relayCandidate({ ...item, id: "openrouter/auto" })).toBeNull();
  expect(relayCandidate({ ...item, id: "example/text:free" })).toBeNull();
  expect(relayCandidate({ ...item, pricing: { ...item.pricing, request: "0.0001" } })).toBeNull();
  expect(relayCandidate({ ...item, pricing: { prompt: "-1", completion: "1" } })).toBeNull();
});
