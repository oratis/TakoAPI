import { SITE_URL } from "@/lib/seo";
import { starterPrompt } from "@/lib/first-call";
import { free, type Target } from "./target";
import { reservation } from "./prices";

// Use the selected ID and a frozen ceiling in every language. Never
// substitute a live user credential or the user's draft message.
export function targetExamples(item: Target) {
  const message = starterPrompt(item.id);
  const max = item.kind === "model" ? Math.min(item.maxOutputTokens, 512) : undefined;
  const cap = item.kind === "model" ? reservation(item.price, item.contextTokens, max!) : item.price.amount;
  const guards: Record<string, string> = {
    ...(free(item) && { "X-Tako-Free-Only": "1" }),
    ...(cap && { "X-Tako-Price-Revision": item.revision, "X-Tako-Max-USD": cap }),
  };
  const request = {
    model: item.id,
    messages: [{ role: "user", content: message }],
    ...(max && { max_tokens: max }),
  };
  const isModel = item.kind === "model";
  const sdkGuards = (uuid: string) =>
    isModel ? `{"Idempotency-Key": ${uuid}, ${JSON.stringify(guards).slice(1)}` : JSON.stringify(guards);
  const curl = (url: string, body: object) =>
    [
      `curl ${SITE_URL}/v1/${url}`,
      '  -H "Authorization: Bearer $TAKO_KEY"',
      '  -H "Content-Type: application/json"',
      ...(isModel ? ['  -H "Idempotency-Key: $(uuidgen)"'] : []),
      ...Object.entries(guards).map(([k, v]) => `  -H "${k}: ${v}"`),
      "  -d '" + JSON.stringify(body).replaceAll("'", "'\\''") + "'",
    ].join(" \\\n");
  return [
    { label: "cURL", code: curl("chat/completions", request) },
    {
      label: "Python",
      code: `import os${isModel ? "\nfrom uuid import uuid4" : ""}
from openai import OpenAI

client = OpenAI(base_url="${SITE_URL}/v1",
                max_retries=0,
                api_key=os.environ["TAKO_KEY"])
reply = client.chat.completions.create(
    model=${JSON.stringify(item.id)},
    messages=${JSON.stringify(request.messages)},${max ? `\n    max_tokens=${max},` : ""}
    extra_headers=${sdkGuards("str(uuid4())")},
)
print(reply.choices[0].message.content)`,
    },
    {
      label: "TypeScript",
      code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${SITE_URL}/v1",
  maxRetries: 0,
  apiKey: process.env.TAKO_KEY,
});
const reply = await client.chat.completions.create(
  ${JSON.stringify(request, null, 2)},
  { headers: ${sdkGuards("crypto.randomUUID()")} }
);
console.log(reply.choices[0].message.content);`,
    },
    ...(item.kind === "agent"
      ? [{ label: "A2A", code: curl(`agents/${encodeURIComponent(item.id)}/message`, { text: message }) }]
      : []),
  ];
}
