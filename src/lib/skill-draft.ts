import { z } from "zod";
import type { Category } from "@/lib/types";

// The original marketplace demo held submissions in React state. Accept an
// explicit copy of one submission, ignoring its review, owner and timestamps.
export const draftSizeLimit = 4 * 1024 * 1024;
export const emptySkillDraft = {
  name: "",
  brief: "",
  description: "",
  whatItDoes: "",
  exampleWorkflow: "",
  requirements: "",
  githubUrl: "",
  clawSkillsUrl: "",
  categoryId: "",
};
export type DraftSource = "github" | "clawskills";
type DraftCategory = Pick<Category, "id" | "name" | "slug">;
const text = z.string().max(500_000).default("");
const draft = z.object({
  name: z.string().max(120).default(""),
  summary: z.string().max(500).optional(),
  brief: z.string().max(500).default(""),
  category: z.string().max(200).default(""),
  source: z.enum(["github", "clawskills"]).optional(),
  githubUrl: z.string().max(500).default(""),
  clawSkillsUrl: z.string().max(500).default(""),
  whatItDoes: text,
  exampleWorkflow: text,
  requirements: text,
});

export function parseSkillDraft(raw: string, categories: DraftCategory[]) {
  const item = draft.parse(JSON.parse(raw));
  const brief = item.summary ?? item.brief;
  const category = categories.find((c) => c.slug === item.category || c.name === item.category);
  const source = item.source ?? (item.clawSkillsUrl ? "clawskills" : "github");
  const form = {
    name: item.name,
    githubUrl: source === "github" ? item.githubUrl : "",
    clawSkillsUrl: source === "clawskills" ? item.clawSkillsUrl : "",
    categoryId: category?.id ?? "",
    brief,
    description: brief,
    whatItDoes: item.whatItDoes,
    exampleWorkflow: item.exampleWorkflow,
    requirements: item.requirements,
  };
  if (!Object.values(form).some((v) => v.trim())) throw new Error("Empty draft");
  return { form, source };
}

export function serializeSkillDraft(
  form: typeof emptySkillDraft,
  source: DraftSource,
  categories: DraftCategory[]
) {
  const { name, brief, whatItDoes, exampleWorkflow, requirements } = form;
  const data = {
    name,
    source,
    summary: brief || form.description,
    category: categories.find((c) => c.id === form.categoryId)?.slug ?? "",
    ...(source === "github" ? { githubUrl: form.githubUrl } : { clawSkillsUrl: form.clawSkillsUrl }),
    whatItDoes,
    exampleWorkflow,
    requirements,
  };
  const result = JSON.stringify(data, null, 2);
  parseSkillDraft(result, categories);
  if (new TextEncoder().encode(result).length > draftSizeLimit) throw new Error("Large draft");
  return result;
}
