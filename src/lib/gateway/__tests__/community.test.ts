import { describe, expect, it } from "vitest";
import { communityDestination, signInReturn } from "../target";
import { emptySkillDraft, parseSkillDraft, serializeSkillDraft } from "@/lib/skill-draft";

describe("community navigation", () => {
  it.each([
    ["projects", "/agents", { kind: "PROJECT", q: "workflow" }],
    ["agents", "/agents", { q: "workflow" }],
    ["skills", "/skills", { q: "workflow" }],
  ] as const)("keeps %s scoped with or without JavaScript", (scope, pathname, query) => {
    expect(communityDestination(scope, " workflow ")).toEqual({ pathname, query });
  });
  it("keeps the scenario when returning to the API catalog", () => {
    const params = new URLSearchParams({ scenario: "frontend", type: "agent", message: "secret", key: "private" });
    expect(signInReturn("/catalog", params)).toBe("/catalog?type=agent&scenario=frontend");
    expect(communityDestination("projects", "  ")).toBeNull();
    expect(communityDestination("https://example.test", "a")).toBeNull();
    expect(communityDestination("agents", "tako_live_example")).toBeNull();
  });
  it("preserves applicable review status but drops unrelated values after signing in", () => {
    const params = new URLSearchParams("tab=skills&status=PENDING&q=private&target=other");
    expect(signInReturn("/profile", params)).toBe("/profile?tab=skills&status=PENDING");
    params.set("status", "DISABLED");
    expect(signInReturn("/profile", params)).toBe("/profile?tab=skills");
    params.set("tab", "agents");
    expect(signInReturn("/profile", params)).toBe("/profile?status=DISABLED");
    params.set("status", "personal");
    expect(signInReturn("/profile", params)).toBe("/profile");
  });
});

describe("local skill submissions", () => {
  const categories = [{ id: "category", name: "Automation", slug: "automation" }];
  it("maps a legacy submission without restoring approval, identity or local counters", () => {
    const saved = {
      id: "untrusted",
      status: "approved",
      owner: "old",
      category: "Automation",
      name: "Example",
      githubUrl: "https://github.com/example/repo",
      summary: "A local submission",
      likes: 800,
    };
    const { form, source } = parseSkillDraft(JSON.stringify(saved), categories);
    expect(source).toBe("github");
    expect(form).toEqual({
      ...emptySkillDraft,
      categoryId: "category",
      name: "Example",
      githubUrl: saved.githubUrl,
      brief: saved.summary,
      description: saved.summary,
    });
  });
  it("round trips only the selected source and remaps the category to the current instance", () => {
    const form = {
      ...emptySkillDraft,
      clawSkillsUrl: "https://clawskills.sh/skills/example",
      githubUrl: "unused",
      name: "Notes",
      categoryId: "category",
      requirements: "Local files",
      exampleWorkflow: "Read a draft",
      whatItDoes: "Edit notes",
    };
    const raw = serializeSkillDraft(form, "clawskills", categories);
    expect(raw).not.toContain("unused");
    expect(parseSkillDraft(raw, [{ ...categories[0], id: "new" }])).toMatchObject({
      source: "clawskills",
      form: { ...form, categoryId: "new", githubUrl: "" },
    });
    expect(parseSkillDraft(raw, []).form.categoryId).toBe("");
  });
  it.each([
    "null",
    "[{}]",
    "{",
    '{"status":"APPROVED"}',
    '{"name":true}',
    JSON.stringify({ summary: "a".repeat(501) }),
  ])("does not apply invalid drafts", (raw) => {
    expect(() => parseSkillDraft(raw, categories)).toThrow();
  });
});
