import { afterEach, describe, expect, it, vi } from "vitest";
import { CONSENT_KEY, trackActivation } from "@/lib/activation-events";
import { discoverySamples } from "@/lib/samples";

afterEach(() => vi.unstubAllGlobals());

describe("activation measurement", () => {
  it.each([null, "denied"])("does not send an event when consent is %s", (value) => {
    const gtag = vi.fn();
    vi.stubGlobal("window", { localStorage: { getItem: () => value }, gtag });
    trackActivation("sign_up");
    expect(gtag).not.toHaveBeenCalled();
  });

  it("records only the entry point or a named stage after opt-in", () => {
    const gtag = vi.fn();
    const getItem = vi.fn(() => "granted");
    vi.stubGlobal("window", { localStorage: { getItem }, gtag });
    trackActivation("activation_cta", "project");
    trackActivation("gateway_completed");
    expect(getItem).toHaveBeenCalledWith(CONSENT_KEY);
    expect(gtag.mock.calls).toEqual([
      ["event", "activation_cta", { entry_point: "project" }],
      ["event", "gateway_completed", {}],
    ]);
  });

  it("keeps onboarding available when storage is blocked", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => { throw Error("blocked"); } } });
    expect(() => trackActivation("api_key_created")).not.toThrow();
  });

  it("gives visitors a usable search example on the homepage", () => {
    const code = discoverySamples(k => k).find(s => s.key === "call")!.code;
    expect(code).toContain('"model":"agentsearch"');
    expect(code).toContain("Bearer $TAKO_KEY");
    expect(code).toContain("Content-Type: application/json");
    expect(code).not.toContain("<agent-slug>");
  });
});
