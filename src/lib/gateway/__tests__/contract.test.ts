import { describe, it, expect, vi } from "vitest";
import { chatRequest, readEvents, readAnswer } from "../adapter";
import { tokenCharge, recurringCharge, reservation, withinBudget } from "../prices";
import { configuredProvider, modelsVisible } from "../registry";
import { validSearch } from "../target";
import { readFilters } from "../records";
import { sameOrigin } from "../access";

const rates = { input: "0.5", output: "2" };
describe("shared USD quote", () => {
  it("combines both sides, rounds once, then multiplies", () => {
    expect(tokenCharge(rates, 1200, 300)).toBe("0.001200");
    expect(recurringCharge(tokenCharge(rates, 1200, 300), 10_000)).toBe("12.000000");
    expect(reservation(rates, 2200, 1000)).toBe("0.002600");
    expect(tokenCharge({ input: "0.25", output: "0.25" }, 1, 1)).toBe("0.000001");
    expect(tokenCharge({ input: "0.5", output: "0.5" }, 1, 1)).toBe("0.000001");
    expect(reservation({ input: "0.000001", output: "0" }, 1000, 500)).toBe("0.000001");
    expect(recurringCharge("0.01", 3)).toBe("0.030000");
  });
  it("bounds any valid input and output split, including cheaper output", () => {
    for (const r of [rates, { input: "3.245633", output: "0.02311" }]) {
      const cap = reservation(r, 17, 7);
      for (let output = 0; output <= 7; output++)
        for (let input = 0; input <= 17 - output; input++)
          expect(withinBudget(tokenCharge(r, input, output), cap)).toBe(true);
    }
  });
  it.each(["-1", "0.0000001", "NaN", "1e3", "", "Infinity"])("rejects %s", (value) => {
    expect(withinBudget("1", value)).toBe(false);
    expect(() => recurringCharge(value, 1)).toThrow();
  });
  it("rejects impossible limits", () => {
    expect(() => reservation(rates, 1200, 1201)).toThrow();
    expect(() => tokenCharge(rates, 0, 0.01)).toThrow();
    expect(() => recurringCharge("1", -1)).toThrow();
  });
});

describe("adapter contracts", () => {
  const request = { model: "model:demo/text", messages: [{ role: "user", content: "Hi" }] };
  it.each([
    { tools: [] },
    { temperature: 0 },
    { stream_options: { include_usage: true } },
    { messages: [{ role: "user", content: [] }] },
    { messages: [{ role: "user", content: "   " }] },
    { max_tokens: 1, max_completion_tokens: 1 },
    { max_tokens: 0 },
  ])("declines unsupported chat parameters %j", (fields) => {
    expect(chatRequest.safeParse({ ...request, ...fields }).success).toBe(false);
  });
  it("does not expose upstream metadata or untrusted usage fields", async () => {
    const row = await readAnswer(
      Response.json({
        vendor: "private",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok", details: "private" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: -1 },
      }).body!
    );
    expect(row.usage).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain("private");
  });
  const event = 'data: {"choices":[{"index":0,"delta":{"content":"世界"},"finish_reason":"stop"}]}\r\n\r\n';
  it("decodes split UTF-8 and CRLF frames, ignoring comments", async () => {
    const delta = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        for (const b of new TextEncoder().encode(": ping\r\n\r\n" + event + "data: [DONE]\r\n\r\n"))
          controller.enqueue(Uint8Array.of(b));
        controller.close();
      },
    });
    await readEvents(body, delta, vi.fn());
    expect(delta).toHaveBeenCalledWith([expect.objectContaining({ delta: { content: "世界" } })]);
  });
  it.each([event, "data: [DONE]\n\n", event + event, event + 'data: {"error":"failed"}\n\n'])(
    "never completes a broken stream",
    async (body) => {
      await expect(readEvents(new Response(body).body!, vi.fn(), vi.fn())).rejects.toThrow();
    }
  );
  it("accepts a single OpenRouter usage trailer without emitting a second choice", async () => {
    const usage = { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 };
    const frame = (content = "", finish_reason: string | null = null) =>
      `data: ${JSON.stringify({
        id: "gen-example",
        choices: [{ index: 0, delta: { content }, finish_reason }],
        usage: { ...usage, cost: 0 },
      })}\n\n`;
    const simulate = (trailer: string) => new Response(event + trailer + "data: [DONE]\n\n").body!;
    const counter = vi.fn(),
      delta = vi.fn(),
      receipt = vi.fn();
    await readEvents(simulate(frame()), delta, counter, receipt);
    expect(delta).toHaveBeenCalledOnce();
    expect(receipt).toHaveBeenCalledWith("gen-example", 0);
    expect(counter).toHaveBeenCalledWith(usage);
    for (const bad of [frame("late"), frame("", "length"), frame() + frame()]) {
      await expect(readEvents(simulate(bad), vi.fn(), vi.fn(), vi.fn())).rejects.toThrow();
    }
  });
  it("accepts the repeated assistant role only in a matching, empty OpenRouter usage trailer", async () => {
    const usage = { prompt_tokens: 19, completion_tokens: 41, total_tokens: 60 };
    const trailer = (role = "assistant", content = "", finish_reason = "stop") =>
      `data: ${JSON.stringify({
        id: "gen-example",
        choices: [{ index: 0, delta: { role, content }, finish_reason }],
        usage: { ...usage, cost: 0 },
      })}\n\n`;
    const body = (tail: string) => new Response(event + tail + "data: [DONE]\n\n").body!;
    const delta = vi.fn(),
      counters = vi.fn(),
      receipt = vi.fn();
    await readEvents(body(trailer()), delta, counters, receipt);
    expect(delta).toHaveBeenCalledOnce();
    expect(counters).toHaveBeenCalledExactlyOnceWith(usage);
    expect(receipt).toHaveBeenCalledExactlyOnceWith("gen-example", 0);
    await expect(readEvents(body(trailer()), vi.fn(), vi.fn())).rejects.toThrow();
    for (const bad of [
      trailer("user"),
      trailer("assistant", "late"),
      trailer("assistant", "", "length"),
      trailer() + trailer(),
    ]) {
      await expect(readEvents(body(bad), vi.fn(), vi.fn(), vi.fn())).rejects.toThrow();
    }
  });
});

describe("access and filtering", () => {
  it("keeps rollout private and fails closed on unknown provider settings", () => {
    vi.stubEnv("TAKO_MODELS", "pilot");
    vi.stubEnv("TAKO_MODEL_PILOT_USERS", "u, v");
    expect(modelsVisible()).toBe(false);
    expect(modelsVisible("v")).toBe(true);
    expect(modelsVisible("w")).toBe(false);
    vi.stubEnv("TAKO_PROVIDER_UNIT_URL", "http://provider.invalid/chat");
    vi.stubEnv("TAKO_PROVIDER_UNIT_KEY", "example");
    vi.stubEnv("TAKO_PROVIDER_UNIT_REGION", "us");
    expect(configuredProvider("UNIT", "us")).toBeNull();
    vi.stubEnv("TAKO_PROVIDER_UNIT_URL", "https://provider.invalid/chat");
    expect(configuredProvider("UNIT", "au")).toBeNull();
    expect(configuredProvider("UNIT", "us")?.url).toBe("https://provider.invalid/chat");
  });
  it("requires a matching JSON origin", () => {
    vi.stubEnv("AUTH_URL", "https://local.example");
    const origin = (value: string) =>
      sameOrigin(
        new Request("https://local.example", { headers: { origin: value, "content-type": "application/json" } })
      );
    expect(origin("https://local.example")).toBe(true);
    expect(origin("https://elsewhere.example")).toBe(false);
    expect(sameOrigin(new Request("https://local.example"))).toBe(false);
  });
  it("rejects secret-shaped search terms and invalid UTC intervals", () => {
    expect(validSearch("tako_live_example")).toBe(false);
    expect(readFilters(new URLSearchParams())?.days).toBe(14);
    expect(readFilters(new URLSearchParams("from=2026-02-30"))).toBeNull();
    expect(readFilters(new URLSearchParams("from=2026-02-12&until=2026-02-12"))).toBeNull();
    expect(readFilters(new URLSearchParams("cursor=nonsense"))).toBeNull();
  });
});
