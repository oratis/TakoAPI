// Opt-in, one synthetic model call against an operator-selected gateway.
// Never echo credentials, model output, provider errors or URL parameters.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readAnswer, readEvents, readJson } from "../src/lib/gateway/adapter";
import { modelIdPattern } from "../src/lib/gateway/registry";
import type { Counters } from "../src/lib/gateway/settlement";

const catalog = z.object({
  object: z.literal("list"),
  data: z.array(z.object({ id: z.string(), object: z.literal("model") })),
});

let stage = "configuration";
let status: number | undefined;
let requestId: string | undefined;
async function main() {
  const [mode, ...extra] = process.argv.slice(2);
  const { TAKO_BASE: base, TAKO_MODEL: model, TAKO_KEY: key, TAKO_PRICE_REVISION: revision } = process.env;
  if (
    extra.length ||
    (mode !== "--json" && mode !== "--stream") ||
    !base ||
    !key ||
    !/^tako_live_[\w-]{32}$/.test(key) ||
    !model ||
    !modelIdPattern.test(model) ||
    !revision ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(revision)
  ) {
    console.error("Set TAKO_BASE, TAKO_MODEL, TAKO_KEY and TAKO_PRICE_REVISION. Choose --json or --stream.");
    process.exitCode = 1;
    return;
  }
  const url = new URL(base);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !(url.protocol === "https:" || (loopback && url.protocol === "http:")) ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error();

  const authorization = `Bearer ${key}`;
  const stream = mode === "--stream";
  stage = "discovery";
  const list = await fetch(url.origin + "/v1/models", {
    headers: { authorization },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  status = list.status;
  if (status !== 200 || !list.body) throw new Error();
  const { data } = catalog.parse(await readJson(list.body));
  if (!data.some((m) => m.id === model)) throw new Error();

  stage = "completion";
  status = undefined;
  const max = 128;
  const response = await fetch(url.origin + "/v1/chat/completions", {
    method: "POST",
    redirect: "error",
    headers: {
      authorization,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      "X-Tako-Free-Only": "1",
      "X-Tako-Max-USD": "0",
      "X-Tako-Price-Revision": revision,
    },
    signal: AbortSignal.timeout(stream ? 130_000 : 40_000),
    body: JSON.stringify({
      model,
      max_tokens: max,
      stream,
      ...(stream && { stream_options: { include_usage: true } }),
      messages: [{ role: "user", content: "What is the capital of France?" }],
    }),
  });
  status = response.status;
  requestId = z.uuid().safeParse(response.headers.get("x-request-id")).data;
  if (status !== 200 || !response.body || !requestId || response.headers.get("x-tako-price-revision") !== revision)
    throw new Error();
  stage = "response";
  const mime = response.headers.get("content-type")?.split(";")[0];
  let usage: Counters | undefined;
  if (stream) {
    if (mime !== "text/event-stream") throw new Error();
    await readEvents(
      response.body,
      () => {},
      (counts) => {
        usage = counts;
      }
    );
  } else {
    if (mime !== "application/json" || response.headers.get("x-tako-settlement") !== "SETTLED") throw new Error();
    usage = (await readAnswer(response.body)).usage;
  }
  stage = "metering";
  if (
    !usage ||
    usage.prompt_tokens <= 0 ||
    usage.completion_tokens <= 0 ||
    usage.completion_tokens > max ||
    usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens
  )
    throw new Error();
  console.log(JSON.stringify({ stream, requestId, status, usage }));
}

main().catch(() => {
  console.error(
    JSON.stringify({ stage, status, requestId, error: "Relay check failed. Inspect the gateway log." })
  );
  process.exitCode = 1;
});
