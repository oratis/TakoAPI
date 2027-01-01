import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { generateApiKey } from "@/lib/apikey";

const { key } = generateApiKey();
const model = "model:lab/local";
const requestId = randomUUID();
const revision = "qa-price";
const usage = { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 };
const text = "Synthetic provider reply";
const headers = { "X-Request-Id": requestId, "X-Tako-Price-Revision": revision };
let base = "";
let mode = "";
const requests: { path: string; headers: Record<string, unknown>; body: string }[] = [];

const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push({ path: req.url!, headers: req.headers, body });
  if (req.url === "/v1/models") {
    res.end(JSON.stringify({ object: "list", data: mode === "hidden" ? [] : [{ id: model, object: "model" }] }));
  } else if (mode === "busy") {
    res.writeHead(429, headers).end(text);
  } else if (mode === "redirect") {
    res.writeHead(307, { Location: "/unexpected" }).end();
  } else if (JSON.parse(body).stream) {
    res.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8" });
    const choices = [{ index: 0, delta: { content: text }, finish_reason: "stop" }];
    res.write(`data: ${JSON.stringify({ choices })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
    res.end(mode === "truncated" ? "" : "data: [DONE]\n\n");
  } else {
    res.writeHead(200, {
      ...headers,
      "Content-Type": "application/json",
      "X-Tako-Settlement": mode === "review" ? "REVIEW" : "SETTLED",
    });
    const choices = [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }];
    res.end(JSON.stringify({ choices, usage: mode === "bad-count" ? { ...usage, total_tokens: 7 } : usage }));
  }
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture");
  base = `http://127.0.0.1:${address.port}`;
});
beforeEach(() => {
  mode = "";
  requests.length = 0;
});
afterAll(() => server.close());

function check(arg: string, origin = base) {
  return new Promise<{ ok: boolean; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "scripts/check-model-call.ts", arg],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          TAKO_KEY: key,
          TAKO_MODEL: model,
          TAKO_BASE: origin,
          TAKO_PRICE_REVISION: revision,
        },
        encoding: "utf8",
        timeout: 8000,
      },
      (err, stdout, stderr) => resolve({ ok: !err, output: stdout + stderr })
    );
  });
}

it.each(["--json", "--stream"])("runs one free, revision-bound probe for %s", async (arg) => {
  const { ok, output } = await check(arg);
  expect(ok).toBe(true);
  expect(JSON.parse(output)).toEqual({ stream: arg === "--stream", requestId, status: 200, usage });
  expect(requests.map((r) => r.path)).toEqual(["/v1/models", "/v1/chat/completions"]);
  expect(requests[1].headers).toMatchObject({
    authorization: `Bearer ${key}`,
    "x-tako-price-revision": revision,
    "x-tako-max-usd": "0",
    "x-tako-free-only": "1",
    "idempotency-key": expect.any(String),
  });
  expect(JSON.parse(requests[1].body)).toMatchObject({ model, stream: arg === "--stream" });
});
it.each(["hidden", "redirect", "busy", "truncated", "review", "bad-count"])(
  "fails closed on %s without retries, secrets or reply text",
  async (issue) => {
    mode = issue;
    const { ok, output } = await check(issue === "truncated" ? "--stream" : "--json");
    expect(ok).toBe(false);
    expect(requests).toHaveLength(issue === "hidden" ? 1 : 2);
    expect(output).not.toContain(key);
    expect(output).not.toContain(text);
    if (issue === "busy") expect(JSON.parse(output)).toMatchObject({ requestId, status: 429 });
  }
);
it("requires an explicit mode and a clean origin", async () => {
  expect((await check("--other")).ok).toBe(false);
  expect((await check("--json", base + "/v1?other")).ok).toBe(false);
  expect(requests).toHaveLength(0);
});
