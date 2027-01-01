import { describe, expect, it } from "vitest";
import { callOutcome, starterAgent, starterPrompt, trialOptions } from "@/lib/first-call";
import type { AgentTarget } from "@/lib/gateway/target";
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

describe("dashboard trial options", () => {
  const agent: AgentTarget = {
    kind: "agent",
    id: "public",
    slug: "public",
    name: "Public",
    revision: "r1",
    runnable: true,
    price: { unit: "free", amount: "0" },
    collector: "platform",
    health: "ok",
    protocols: ["A2A"],
    streaming: false,
    scenarios: [],
    updatedAt: "",
    provider: "",
    description: "",
    version: "0.3",
  };
  const search = { ...agent, id: "agentsearch", slug: "agentsearch", revision: "r2" };

  it("offers only runnable free agents for both the default and manual selection", () => {
    const options = trialOptions(
      [
        agent,
        { ...agent, slug: "protected", runnable: false },
        { ...agent, slug: "paid", price: { unit: "call", amount: "1" } },
        search,
      ],
      null
    );
    expect(options.agents).toEqual([agent, search]);
    expect(options.target).toBe(search);
    expect(trialOptions(options.agents, agent.slug).target).toBe(agent);
  });

  it("never redirects a pinned draft to another agent when the catalog refreshes", () => {
    const items = [agent, { ...search, runnable: false }];
    expect(trialOptions(items, null).target).toBe(agent);
    expect(trialOptions(items, search.slug).target).toBeUndefined();
    expect(trialOptions(items, "").target).toBeUndefined();
    expect(trialOptions([], null).target).toBeUndefined();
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
