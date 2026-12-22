import { z } from "zod";
import { newRpcId } from "@/lib/apikey";

// Two request shapes, on purpose:
//   { text: "..." }                                  — the shorthand the installed skill,
//                                                      the MCP `invoke_agent` tool and every
//                                                      docs/README snippet send.
//   { message: { role, parts }, taskId, contextId }  — a real A2A message, so a multi-turn
//                                                      task can be continued through the
//                                                      gateway and file/data parts survive.
// `parts` is loose: we only need to read text parts, and a file or data part must reach the
// upstream with its payload intact rather than being stripped by a strict schema.
const partSchema = z.looseObject({
  kind: z.string().optional(),
  text: z.string().optional(),
});

export const messageBodySchema = z.object({
  text: z.string().optional(),
  message: z
    .union([
      z.string(),
      z.looseObject({
        role: z.enum(["user", "agent"]).optional(),
        parts: z.array(partSchema).optional(),
        messageId: z.string().optional(),
        taskId: z.string().optional(),
        contextId: z.string().optional(),
      }),
    ])
    .optional(),
  taskId: z.string().optional(),
  contextId: z.string().optional(),
});

type A2APart = z.infer<typeof partSchema>;

/** True when a part actually carries something for the agent to act on. */
function hasContent(part: A2APart): boolean {
  if (typeof part.text === "string" && part.text.length > 0) return true;
  // file/data parts keep their payload under keys we deliberately don't inspect, so a
  // part that names a non-text kind counts as content even though it reads as empty here.
  return typeof part.kind === "string" && part.kind !== "text";
}

/**
 * The A2A Message to forward, or null when the request carries nothing to say.
 *
 * `taskId` / `contextId` are accepted at the top level for convenience but belong on the
 * Message itself in A2A, which is where they are placed; a value already inside `message`
 * wins. `messageId` is required by the spec and generated when the caller omits it.
 */
export function buildMessage(body: z.infer<typeof messageBodySchema>): Record<string, unknown> | null {
  const supplied = typeof body.message === "object" ? body.message : undefined;
  const shorthand = body.text ?? (typeof body.message === "string" ? body.message : undefined);

  const parts: A2APart[] = supplied?.parts
    ? supplied.parts.map((part) =>
        // A2A discriminates parts by `kind`; fill it in for a caller that sent bare text.
        part.kind === undefined && typeof part.text === "string" ? { ...part, kind: "text" } : part
      )
    : shorthand !== undefined
      ? [{ kind: "text", text: shorthand }]
      : [];
  if (!parts.some(hasContent)) return null;

  const taskId = supplied?.taskId ?? body.taskId;
  const contextId = supplied?.contextId ?? body.contextId;
  return {
    ...supplied,
    kind: "message",
    messageId: supplied?.messageId ?? newRpcId(),
    role: supplied?.role ?? "user",
    parts,
    ...(taskId ? { taskId } : {}),
    ...(contextId ? { contextId } : {}),
  };
}
