import { describe, expect, it } from "vitest";
import { callOutcome, starterAgent, starterPrompt } from "@/lib/first-call";
import { gatewaySamples } from "@/lib/samples";

describe("first-call examples", () => {
  const protectedAgent = { slug: "other", name: "Other", securitySchemes: { key: { type: "apiKey" } } };
  const fallback = { slug: "public", name: "Public" };
  const search = { slug: "agentsearch", name: "Search", securitySchemes: { public: { type: "none" } } };

  it("recommends a public agent only when present in the filtered result", () => {
    expect(starterAgent([protectedAgent, fallback, search])).toBe(search);
    expect(starterAgent([protectedAgent, fallback])).toBe(fallback);
    expect(starterAgent([{ ...search, securitySchemes: protectedAgent.securitySchemes }])).toBeUndefined();
    expect(starterAgent([])).toBeUndefined();
  });

  it("uses the same read-only prompt in the form and all four snippets", () => {
    for (const sample of gatewaySamples(search.slug)) {
      expect(sample.code).toContain(starterPrompt(search.slug));
      expect(sample.code).toContain(search.slug);
    }
    expect(starterPrompt(fallback.slug)).toBe("Hello");
  });

  it("loads the Python key from the environment instead of passing a literal", () => {
    const python = gatewaySamples(search.slug).find((sample) => sample.key === "python")!.code;
    expect(python).toContain("import os");
    expect(python).toContain('api_key=os.environ["TAKO_KEY"]');
    expect(python).not.toContain("$TAKO_KEY");
  });
});

describe("first-call completion", () => {
  it.each([null, "completed", "TASK_STATE_COMPLETED"])("recognizes a reply (%s)", (taskState) => {
    expect(callOutcome({ status: 200, taskState })).toBe("completed");
  });

  it.each(["submitted", "working", "input-required", "auth-required", "TASK_STATE_WORKING", "TASK_STATE_INPUT_REQUIRED"])(
    "keeps an unfinished task (%s) pending", (taskState) => {
      expect(callOutcome({ status: 200, taskState })).toBe("pending");
    }
  );

  it.each(["failed", "rejected", "canceled", "cancelled", "TASK_STATE_FAILED", "unknown", "unexpected"])(
    "rejects a failed or indeterminate task (%s) even with HTTP 200", (taskState) => {
      expect(callOutcome({ status: 200, taskState })).toBe("failed");
    }
  );

  it("does not mistake acknowledgements, HTTP errors or RPC errors for a completed task", () => {
    expect(callOutcome({ status: 202 })).toBe("pending");
    expect(callOutcome({ status: 503, taskState: "completed" })).toBe("failed");
    expect(callOutcome({ status: 200, errorCode: "UPSTREAM_RPC_ERROR" })).toBe("failed");
  });
});
