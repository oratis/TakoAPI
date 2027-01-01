import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const session = vi.hoisted(() => ({ id: "", role: "user" }));
vi.mock("@/lib/auth", () => ({ auth: async () => (session.id ? { user: { ...session } } : null) }));
vi.mock("next/cache", () => ({ unstable_cache: (load: unknown) => load }));
vi.mock("@/lib/payments/reconcile", () => ({
  reconcilePayments: vi.fn(async () => ({ topUps: {}, refunds: {} })),
}));

const tag = "qa-" + randomUUID();
const model = `model:lab/${tag}`;
const endpoint = "https://local.example";
const config = {
  action: "publish" as const,
  id: model,
  slug: tag,
  provider: "Lab",
  expectedVersion: 0,
  name: tag,
  description: "text",
  contextTokens: 2200,
  maxOutputTokens: 1000,
  streaming: true,
  inputUsd: "0.50",
  outputUsd: "2",
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  route: {
    alias: "QA",
    region: "lab",
    upstreamModel: "private-id",
    inputCostUsd: "0.30",
    outputCostUsd: "1",
    tokenField: "max_tokens" as const,
  },
  approved: true as const,
};
const usage = { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 };
const reply = {
  model: "private-id",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage,
};
const prompt = "a message that must not be in logs";
const payload = { model, messages: [{ role: "user", content: prompt }], max_tokens: 1000 };
const sse = [
  { choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  { choices: [], usage },
]
  .map((x) => `data: ${JSON.stringify(x)}\n\n`)
  .join("");

describe.skipIf(!url)("model gateway on an isolated Postgres", () => {
  let db: typeof import("@/lib/prisma").prisma;
  let chat: typeof import("@/app/v1/chat/completions/route").POST;
  let list: typeof import("@/app/v1/models/route").GET;
  let run: typeof import("@/app/api/playground/run/route").POST;
  let publish: typeof import("../publish").publish;
  let settlement: typeof import("../settlement");
  let records: typeof import("../records");
  let admin: string, userId: string, apiKeyId: string, secret: string, revision: string;
  let currentVersion: number;
  const upstream = vi.fn();

  function settings() {
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("AUTH_URL", endpoint);
    vi.stubEnv("TAKO_MODELS", "public");
    vi.stubEnv("TAKO_MODEL_EXECUTION", "1");
    vi.stubEnv("TAKO_MODEL_PAID", "1");
    vi.stubEnv("TAKO_CREDIT_FLOOR_USD", "0");
    vi.stubEnv("TAKO_PROVIDER_QA_URL", "https://provider.invalid/chat");
    vi.stubEnv("TAKO_PROVIDER_QA_KEY", "fake-provider-key");
    vi.stubEnv("TAKO_PROVIDER_QA_REGION", "lab");
  }
  beforeAll(async () => {
    settings();
    db = (await import("@/lib/prisma")).prisma;
    chat = (await import("@/app/v1/chat/completions/route")).POST;
    list = (await import("@/app/v1/models/route")).GET;
    run = (await import("@/app/api/playground/run/route")).POST;
    publish = (await import("../publish")).publish;
    settlement = await import("../settlement");
    records = await import("../records");
    admin = (await db.user.create({ data: { name: tag, role: "admin" } })).id;
  });
  beforeEach(async () => {
    settings();
    session.role = "user";
    const expectedVersion = (await db.gatewayModel.findUnique({ where: { id: model } }))?.version ?? 0;
    currentVersion = expectedVersion + 1;
    expect(await publish({ ...config, expectedVersion }, admin)).toMatchObject({
      status: 200,
      version: currentVersion,
    });
    revision = (await db.priceRevision.findFirstOrThrow({ where: { modelId: model, version: currentVersion } }))
      .id;
    const { key, prefix, hashedKey } = (await import("@/lib/apikey")).generateApiKey();
    userId = (await db.user.create({ data: { name: tag } })).id;
    session.id = userId;
    secret = key;
    apiKeyId = (await db.apiKey.create({ data: { userId, prefix, hashedKey } })).id;
    await db.creditBalance.create({ data: { userId, balanceUsd: "1.00" } });
    await db.ledgerEntry.create({ data: { userId, amountUsd: "1.00", type: "ADJUST" } });
    upstream
      .mockReset()
      .mockImplementation(async () => Response.json(reply, { headers: { "x-request-id": "upstream-reference" } }));
    vi.stubGlobal("fetch", upstream);
  });

  afterAll(async () => {
    await (await import("@/lib/requestLog")).flushRequestLogs();
    await db.requestLog.deleteMany({ where: { userAgent: tag } });
    const keys = await db.apiKey.findMany({ where: { user: { name: tag } }, select: { id: true } });
    await db.rateLimitBucket.deleteMany({
      where: { key: { in: keys.flatMap((k) => [`gw:${k.id}`, `gw-log:${k.id}`]) } },
    });
    await db.settlement.deleteMany({ where: { invocation: { modelId: model } } });
    await db.invocation.deleteMany({ where: { OR: [{ modelId: model }, { agent: { publisherId: admin } }] } });
    await db.agent.deleteMany({ where: { publisherId: admin } });
    await db.providerRoute.deleteMany({ where: { revision: { modelId: model } } });
    await db.priceRevision.deleteMany({ where: { modelId: model } });
    await db.gatewayModel.deleteMany({ where: { id: model } });
    await db.adminLog.deleteMany({ where: { adminId: admin } });
    await db.user.deleteMany({ where: { name: tag } });
    await db.$disconnect();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function send(fields: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
    return chat(
      new NextRequest(endpoint + "/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + secret, ...headers },
        body: JSON.stringify({ ...payload, ...fields }),
      })
    );
  }
  function play(fields: Record<string, unknown> = {}, origin = endpoint) {
    return run(
      new NextRequest(endpoint + "/api/playground/run", {
        method: "POST",
        headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          keyId: apiKeyId,
          target: model,
          message: prompt,
          revision,
          cap: "0.0026",
          maxTokens: 1000,
          request: randomUUID(),
          ...fields,
        }),
      })
    );
  }
  async function funds() {
    const account = await db.creditBalance.findUniqueOrThrow({ where: { userId } });
    const debits = await db.ledgerEntry.count({ where: { userId, type: "DEBIT" } });
    return { held: Number(account.heldUsd), balance: Number(account.balanceUsd), debits };
  }
  const untouched = { held: 0, balance: 1, debits: 0 };
  const charged = { held: 0, balance: 0.9988, debits: 1 };

  it("uses only eligible models and projects no supplier secrets", async () => {
    const get = async () =>
      list(new NextRequest(endpoint + "/v1/models", { headers: { authorization: "Bearer " + secret } }));
    const result = await (await get()).json();
    expect(result.data).toContainEqual(expect.objectContaining({ id: model }));
    expect(JSON.stringify(result)).not.toContain("private-id");
    vi.stubEnv("TAKO_MODELS", "pilot");
    expect((await (await get()).json()).data).toEqual([]);
    expect((await send()).status).toBe(404);
    vi.stubEnv("TAKO_MODEL_PILOT_USERS", userId);
    vi.stubEnv("TAKO_MODEL_PAID", "0");
    expect((await send()).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("keeps the pilot inventory private across sign-in, opt-out and pause", async () => {
    const { GET } = await import("@/app/api/catalog/route");
    vi.stubEnv("TAKO_MODELS", "pilot");
    vi.stubEnv("TAKO_MODEL_PILOT_USERS", userId);
    const get = async () => {
      const res = await GET(new NextRequest(endpoint + "/api/catalog?type=model&q=" + tag));
      expect(res.headers.get("cache-control")).toContain("private, no-store");
      return (await res.json()).items;
    };
    expect(await get()).toEqual([expect.objectContaining({ id: model, revision })]);
    expect(JSON.stringify(await get())).not.toContain("private-id");
    session.id = admin;
    expect(await get()).toEqual([]);
    session.id = "";
    expect(await get()).toEqual([]);
    session.id = userId;
    vi.stubEnv("TAKO_MODEL_EXECUTION", "0");
    expect(await get()).toEqual([]);
    const denied = await play();
    expect(denied.status).toBe(404);
    expect(denied.headers.has("x-request-id")).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("requires a current admin role, a same-origin POST and an approved deployment", async () => {
    vi.stubEnv("TAKO_CUDDLER_ROUTES", JSON.stringify({ "selfhost:local-test": { region: "local" } }));
    vi.stubEnv("SELFHOST_INFERENCE_BASE_URL", "https://private.example/v1");
    vi.stubEnv("SELFHOST_INFERENCE_KEY", "test-only-deployment");
    vi.stubEnv("OPENROUTER_API_KEY", undefined);
    const { GET, POST } = await import("@/app/api/admin/gateway/models/route");
    const path = endpoint + "/api/admin/gateway/models";
    const headers = { "user-agent": tag, "content-type": "application/json", origin: endpoint };
    const get = () => GET(new NextRequest(path, { headers }));
    const change = (input: object, origin = endpoint) =>
      POST(
        new NextRequest(path, { method: "POST", headers: { ...headers, origin }, body: JSON.stringify(input) })
      );
    session.role = "admin";
    expect((await get()).status).toBe(403);
    session.id = admin;
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toMatchObject({
      canImport: false,
      routes: [{ id: "selfhost:local-test", region: "local" }],
    });
    expect(body).not.toContain("test-only-deployment");
    expect(body).not.toContain("private.example");
    expect(body).not.toContain("fake-provider-key");
    expect(body).not.toContain("https://provider.invalid");
    const update = { ...config, expectedVersion: currentVersion };
    expect((await change(update, "https://another.example")).status).toBe(403);
    expect((await change({ ...update, approved: false })).status).toBe(400);
    expect((await change({ ...update, route: { ...config.route, url: "https://example.test" } })).status).toBe(
      400
    );
    expect((await change({ ...update, route: { ...config.route, region: "other" } })).status).toBe(409);
    expect((await change(update)).status).toBe(200);
    expect(
      await db.adminLog.findFirst({
        where: { adminId: admin, targetId: model, detail: { contains: `"version":${currentVersion + 1}` } },
      })
    ).toMatchObject({ action: "gateway.publish" });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("keeps community suggestions separate from callable scenario results and hides unapproved rows", async () => {
    const { GET } = await import("@/app/api/catalog/route");
    const category = await db.category.create({ data: { name: tag, slug: tag } });
    const prefix = tag + "-community-";
    const common = { name: tag, description: tag };
    const skill = { ...common, categoryId: category.id };
    const agent = {
      ...common,
      publisherId: admin,
      scenarios: ["frontend", "frontend", "private"],
      status: "APPROVED" as const,
    };
    const hosted = { ...agent, kind: "HOSTED" as const, endpointUrl: "https://example.test", healthStatus: "ok" };
    try {
      await db.skill.createMany({
        data: [
          { ...skill, slug: prefix + "skill", status: "APPROVED" },
          { ...skill, slug: prefix + "pending", status: "PENDING" },
        ],
      });
      await db.agent.createMany({
        data: [
          { ...agent, slug: prefix + "project", kind: "PROJECT" },
          { ...agent, slug: prefix + "pending", kind: "PROJECT", status: "PENDING" },
          { ...hosted, slug: prefix + "agent", protocols: ["A2A"] },
          { ...hosted, slug: prefix + "down", protocols: ["A2A"], healthStatus: "down" },
          { ...hosted, slug: prefix + "other", protocols: ["A2A"], scenarios: [] },
        ],
      });
      const path = endpoint + "/api/catalog?type=agent&scenario=frontend&q=" + tag;
      const result = await GET(new NextRequest(path + "&include=community"));
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toBe("private, no-store");
      const data = await result.json();
      expect(data.partial).toBe(false);
      expect(data.items).toHaveLength(1);
      expect(data.items[0]).toMatchObject({ id: prefix + "agent", scenarios: ["frontend"] });
      expect(data.projects).toEqual([{ name: tag, slug: prefix + "project" }]);
      expect(data.skills).toEqual([{ name: tag, slug: prefix + "skill" }]);
      const plain = await (await GET(new NextRequest(path))).json();
      expect(plain.items).toEqual(data.items);
      expect(plain).not.toHaveProperty("projects");
      expect(plain).not.toHaveProperty("skills");
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      await db.agent.deleteMany({ where: { publisherId: admin, slug: { startsWith: prefix } } });
      await db.skill.deleteMany({ where: { categoryId: category.id } });
      await db.category.delete({ where: { id: category.id } });
    }
  });

  it("preserves exact Agent slugs over model IDs even on a late import", async () => {
    const agent = await db.agent.create({
      data: {
        slug: model,
        publisherId: admin,
        name: tag,
        kind: "PROJECT",
        description: tag,
        status: "APPROVED",
      },
    });
    try {
      expect(await publish({ ...config, expectedVersion: currentVersion }, admin)).toMatchObject({ status: 409 });
      const models = await list(
        new NextRequest(endpoint + "/v1/models", { headers: { authorization: "Bearer " + secret } })
      );
      expect((await models.json()).data.some((x: { id: string }) => x.id === model)).toBe(false);
      const response = await send();
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toContain("open-source project");
      expect(await funds()).toEqual(untouched);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      await db.agent.delete({ where: { id: agent.id } });
    }
  });

  it("settles exactly once and links usage to private request and ledger rows", async () => {
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ model, usage });
    expect(await funds()).toEqual(charged);
    const id = response.headers.get("x-request-id")!;
    const row = await records.requestDetail(userId, id);
    expect(row).toMatchObject({
      target: model,
      priceRef: revision,
      quotedUsd: "0.002600",
      inputTokens: 1200,
      outputTokens: 300,
      settlement: "SETTLED",
      billedUsd: "0.001200",
      ledger: [{ amountUsd: "-0.001200" }],
    });
    expect(await records.requestDetail(admin, id)).toBeNull();
    for (const sensitive of [secret, prompt, "upstream-reference", "fake-provider-key", "private-id"])
      expect(JSON.stringify(row)).not.toContain(sensitive);
    expect(upstream.mock.calls[0][1].body).toContain("private-id");
    const filters = records.readFilters(new URLSearchParams({ target: model, key: apiKeyId }))!;
    const report = await records.usageReport(userId, filters);
    expect(report.days).toHaveLength(14);
    expect(report.totals).toMatchObject({
      requests: 1,
      executed: 1,
      completed: 1,
      inputTokens: 1200,
      billedUsd: "0.001200",
    });
    expect(report.targets[0]).toMatchObject({ target: model });
    expect((await records.listRequests(userId, filters)).items[0]).toMatchObject({ id, outcome: "completed" });
  });

  it("rejects options, old prices, hidden fees and large caps before dispatch", async () => {
    expect((await send({ tools: [] })).status).toBe(400);
    expect((await send({ max_tokens: 1001 })).status).toBe(400);
    for (const [name, value] of [
      ["X-Tako-Price-Revision", "old"],
      ["X-Tako-Max-USD", "0.002599"],
      ["X-Tako-Free-Only", "1"],
    ]) {
      expect((await send({}, { [name]: value })).status).toBe(409);
    }
    expect(upstream).not.toHaveBeenCalled();
    expect(await funds()).toEqual(untouched);
    const filters = records.readFilters(new URLSearchParams("limit=2"))!;
    const first = await records.listRequests(userId, filters);
    const second = await records.listRequests(
      userId,
      records.readFilters(new URLSearchParams({ limit: "2", cursor: first.next! }))!
    );
    expect(new Set([...first.items, ...second.items].map((x) => x.id)).size).toBe(4);
    expect((await records.usageReport(userId, filters)).totals).toMatchObject({
      requests: 5,
      executed: 0,
      failed: 5,
    });
  });

  it("links interactive rate limits to a declined record with no provider attempt", async () => {
    await db.apiKey.update({ where: { id: apiKeyId }, data: { rateLimit: 1 } });
    expect((await play({ cap: "0" })).status).toBe(409);
    const limited = await play();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    const id = limited.headers.get("x-request-id")!;
    expect(await records.requestDetail(userId, id)).toMatchObject({
      settlement: "DECLINED",
      status: 429,
      ledger: [],
    });
    expect(await db.routeAttempt.count({ where: { invocationId: id } })).toBe(0);
    expect(upstream).not.toHaveBeenCalled();
    expect(await funds()).toEqual(untouched);
  });

  it("makes exactly one provider call under concurrent retries", async () => {
    const headers = { "Idempotency-Key": randomUUID() };
    const results = await Promise.all(Array.from({ length: 12 }, () => send({}, headers)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(new Set(results.map((r) => r.headers.get("x-request-id"))).size).toBe(1);
    expect((await (await send({ max_tokens: 350 }, headers)).json()).error.code).toBe("idempotency_conflict");
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(await funds()).toEqual(charged);
  });
  it("audits model charges independently of the balance and debit checks", async () => {
    const { reconcileLedger } = await import("@/lib/ledgerReconciliation");
    const result = await send();
    const id = result.headers.get("x-request-id")!;
    const audit = async () =>
      (await reconcileLedger()).flatMap((c) => c.sample.filter((row) => row.id === id).map(() => c.name));
    expect(await audit()).toEqual([]);
    await db.usageRecord.update({ where: { invocationId: id }, data: { inputTokens: 1400 } });
    expect(await audit()).toContain("model_vs_quote");
    await db.ledgerEntry.create({ data: { userId, type: "DEBIT", amountUsd: "-0.000100", invocationId: id } });
    expect(await audit()).toContain("model_duplicate_debit");
  });
  it("never lets two affordable-looking requests spend one hold", async () => {
    await db.creditBalance.update({ where: { userId }, data: { balanceUsd: "0.002600" } });
    const results = await Promise.all(Array.from({ length: 10 }, () => send()));
    expect(results.filter((r) => r.status === 402)).toHaveLength(9);
    expect(await funds()).toEqual({ held: 0, balance: 0.0014, debits: 1 });
  });
  it.each([undefined, { ...usage, total_tokens: 999 }, { ...usage, completion_tokens: 1001, total_tokens: 2201 }])(
    "flags untrusted usage and expires its hold",
    async (bad) => {
      upstream.mockResolvedValueOnce(Response.json({ ...reply, usage: bad }));
      const response = await send();
      expect(response.headers.get("x-tako-settlement")).toBe("REVIEW");
      const id = response.headers.get("x-request-id")!;
      expect(await funds()).toEqual({ ...untouched, held: 0.0026 });
      await db.settlement.update({ where: { invocationId: id }, data: { deadline: new Date(0) } });
      await Promise.all([settlement.sweepSettlements(userId), settlement.sweepSettlements(userId)]);
      expect(await funds()).toEqual(untouched);
    }
  );

  it("expires a reviewed call on the payment schedule and prunes only old operational metadata", async () => {
    const { GET: payments } = await import("@/app/api/cron/payments/route");
    const { POST: retention } = await import("@/app/api/cron/retention/route");
    vi.stubEnv("CRON_SECRET", tag);
    const cron = (name: string, authorized: boolean) =>
      new NextRequest(endpoint + "/api/cron/" + name, {
        headers: authorized ? { authorization: "Bearer " + tag } : {},
      });
    const headers = { "Idempotency-Key": randomUUID() };
    upstream.mockResolvedValueOnce(
      Response.json({ ...reply, usage: null }, { headers: { "x-request-id": "older-ref" } })
    );
    const id = (await send({}, headers)).headers.get("x-request-id")!;
    const recent = (await send({}, { "Idempotency-Key": randomUUID() })).headers.get("x-request-id")!;
    const old = new Date(Date.now() - 91 * 86_400_000);
    await db.settlement.update({ where: { invocationId: id }, data: { deadline: old } });
    await db.invocation.update({ where: { id }, data: { createdAt: old } });
    await db.routeAttempt.updateMany({ where: { invocationId: id }, data: { createdAt: old } });
    const load = (id: string) =>
      db.invocation.findUniqueOrThrow({
        where: { id },
        include: { attempts: true, settlement: true },
      });
    expect((await payments(cron("payments", false))).status).toBe(401);
    expect((await retention(cron("retention", false))).status).toBe(401);
    expect(await load(id)).toMatchObject({
      fingerprint: expect.any(String),
      attempts: [{ upstreamRef: "older-ref" }],
      settlement: { state: "REVIEW" },
    });
    expect(await (await payments(cron("payments", true))).json()).toMatchObject({ gatewayReleased: 1 });
    expect(await (await retention(cron("retention", true))).json()).toMatchObject({ gatewayPruned: 2 });
    expect(await load(id)).toMatchObject({
      dedupeKey: expect.any(String),
      fingerprint: null,
      attempts: [{ upstreamRef: null }],
      settlement: { state: "RELEASED" },
    });
    expect(await load(recent)).toMatchObject({
      fingerprint: expect.any(String),
      attempts: [{ upstreamRef: "upstream-reference" }],
      settlement: { state: "SETTLED" },
    });
    expect((await send({}, headers)).status).toBe(409);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(await funds()).toEqual(charged);
    expect(await settlement.pruneGatewayMetadata()).toBe(0);
  });

  it("waits for the final usage record before terminating a stream", async () => {
    upstream.mockResolvedValueOnce(new Response(sse + "data: [DONE]\n\n"));
    const response = await send({ stream: true, stream_options: { include_usage: true } });
    const text = await response.text();
    expect(text).toContain(JSON.stringify(usage));
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
    expect(await funds()).toEqual(charged);
  });
  it("releases without a synthetic success on partial SSE", async () => {
    upstream.mockResolvedValueOnce(new Response(sse));
    const text = await (await send({ stream: true })).text();
    expect(text).not.toContain("[DONE]");
    expect(text).toContain("upstream_error");
    expect(await funds()).toEqual(untouched);
  });
  it("releases once on client disconnect after the first delta", async () => {
    const aborted = vi.fn();
    upstream.mockImplementationOnce(
      async (_, options: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sse.split("\n\n")[0] + "\n\n"));
              options.signal!.addEventListener("abort", () => {
                aborted();
                controller.error(options.signal!.reason);
              });
            },
          })
        )
    );
    const response = await send({ stream: true });
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"content":"ok"');
    await reader.cancel();
    expect(aborted).toHaveBeenCalledOnce();
    const detail = await records.requestDetail(userId, response.headers.get("x-request-id")!);
    expect(detail).toMatchObject({ taskState: "cancelled", status: 499, settlement: "RELEASED", ledger: [] });
    expect(await funds()).toEqual(untouched);
  });
  it("does not charge unmetered stream completions or invent usage", async () => {
    upstream.mockResolvedValueOnce(
      new Response(sse.split("\n\n").slice(0, 2).join("\n\n") + "\n\ndata: [DONE]\n\n")
    );
    const response = await send({ stream: true, stream_options: { include_usage: true } });
    const text = await response.text();
    expect(text).toContain("[DONE]");
    expect(text).not.toContain("prompt_tokens");
    expect(await records.requestDetail(userId, response.headers.get("x-request-id")!)).toMatchObject({
      settlement: "REVIEW",
      inputTokens: null,
      outputTokens: null,
      reason: "usage_unverified",
      ledger: [],
    });
    await db.settlement.update({
      where: { invocationId: response.headers.get("x-request-id")! },
      data: { deadline: new Date(0) },
    });
    expect(await settlement.sweepSettlements(userId)).toBe(1);
    expect(await funds()).toEqual(untouched);
  });
  it("drops a timeout before dispatching any response body", async () => {
    const timeout = new DOMException("Upstream timed out", "TimeoutError");
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort(timeout));
    upstream.mockRejectedValueOnce(timeout);
    try {
      const response = await send({ stream: true });
      expect(response.status).toBe(504);
      expect(await records.requestDetail(userId, response.headers.get("x-request-id")!)).toMatchObject({
        status: 504,
        errorCode: "upstream_timeout",
        settlement: "RELEASED",
        ledger: [],
      });
      expect(await funds()).toEqual(untouched);
    } finally {
      timer.mockRestore();
    }
  });

  it("keeps history owner-only after key revocation and isolates the old Agent report", async () => {
    const detail = await import("@/app/api/invocations/[id]/route");
    const report = await import("@/app/api/usage/v2/route");
    const legacy = await import("@/app/api/usage/route");
    const response = await send();
    const id = response.headers.get("x-request-id")!;
    await db.apiKey.update({ where: { id: apiKeyId }, data: { revokedAt: new Date() } });
    const query = new NextRequest(endpoint + "/api/usage/v2?key=" + apiKeyId);
    const read = () => detail.GET(query, { params: Promise.resolve({ id }) });
    expect(await (await legacy.GET()).json()).toMatchObject({ totalCalls: 0, recent: [], totalSpendUsd: 0 });
    expect((await read()).status).toBe(200);
    expect(await (await report.GET(query)).json()).toMatchObject({
      totals: { requests: 1, billedUsd: "0.001200" },
    });
    session.id = admin;
    expect((await read()).status).toBe(404);
    expect(await (await report.GET(query)).json()).toMatchObject({
      totals: { requests: 0, billedUsd: "0.000000" },
    });
    session.id = "";
    expect((await read()).status).toBe(401);
    expect((await report.GET(query)).status).toBe(401);
  });
  it.each(["17", "vendor-private", "99999"])(
    "passes only a bounded numeric 429 retry hint (%s)",
    async (retry) => {
      upstream.mockResolvedValueOnce(
        new Response("vendor-private", {
          status: 429,
          headers: { "retry-after": retry, "x-caller": "vendor-private" },
        })
      );
      const rejected = await send();
      expect(rejected.status).toBe(429);
      expect(rejected.headers.get("retry-after")).toBe(retry === "17" ? "17" : null);
      expect(rejected.headers.has("x-caller")).toBe(false);
      expect((await rejected.json()).error.code).toBe("provider_busy");
      expect(upstream).toHaveBeenCalledOnce();
      expect(await funds()).toEqual(untouched);
    }
  );
  it("never relays raw upstream errors or charges for a rejected call", async () => {
    upstream.mockResolvedValueOnce(new Response("sensitive", { status: 500 }));
    const result = await send();
    expect(result.status).toBe(502);
    expect(await result.text()).not.toContain("sensitive");
    expect(await funds()).toEqual(untouched);
  });

  it("requires the same origin, session, live ownership and current confirmation", async () => {
    expect((await play({}, "https://elsewhere.example")).status).toBe(403);
    session.id = "";
    expect((await play()).status).toBe(401);
    session.id = admin;
    expect((await play()).status).toBe(403);
    session.id = userId;
    expect((await play({ revision: "stale" })).status).toBe(409);
    expect((await play()).status).toBe(200);
    await db.apiKey.update({ where: { id: apiKeyId }, data: { revokedAt: new Date() } });
    expect((await play()).status).toBe(403);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(await funds()).toEqual(charged);
  });
  it("rechecks free eligibility and tolerates no side-effectful switch", async () => {
    const data = {
      slug: tag,
      kind: "HOSTED" as const,
      name: tag,
      publisherId: admin,
      description: "test",
      endpointUrl: "https://agent.invalid",
      status: "APPROVED" as const,
      healthStatus: "ok",
      protocols: ["A2A" as const],
    };
    const row = await db.agent.create({ data });
    const { agentQuote } = await import("../catalog");
    const input = { target: tag, revision: agentQuote(row).revision, cap: "0", maxTokens: undefined };
    upstream.mockResolvedValueOnce(
      Response.json({ jsonrpc: "2.0", id: 1, result: { kind: "message", parts: [{ kind: "text", text: "ok" }] } })
    );
    const response = await play(input);
    expect(response.status).toBe(200);
    expect(await records.requestDetail(userId, response.headers.get("x-request-id")!)).toMatchObject({
      source: "playground",
      target: tag,
    });
    await db.agent.update({ where: { id: row.id }, data: { pricingModel: "PER_CALL", unitPriceUsd: "2.00" } });
    const paid = await db.agent.findUniqueOrThrow({ where: { id: row.id } });
    expect((await send({ model: tag }, { "x-tako-price-revision": input.revision })).status).toBe(409);
    expect((await send({ model: tag }, { "x-tako-max-usd": "1.99" })).status).toBe(409);
    const low = await play({ ...input, revision: agentQuote(paid).revision, cap: "2" });
    expect(low.status).toBe(402);
    expect(await records.requestDetail(userId, low.headers.get("x-request-id")!)).toMatchObject({
      status: 402,
      errorCode: "insufficient_credit",
      ledger: [],
    });
    await db.agent.update({ where: { id: row.id }, data: { paymentMode: "UPSTREAM_X402" } });
    expect((await play(input)).status).toBe(409);
    const legacy = await import("@/app/api/usage/route");
    expect(await (await legacy.GET()).json()).toMatchObject({ totalCalls: 1, hasCompletedCall: true });
    const v2 = await records.usageReport(userId, records.readFilters(new URLSearchParams())!);
    expect(v2.totals).toMatchObject({ executed: 1, requests: 3, completed: 1, failed: 2 });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(await funds()).toEqual(untouched);
  });
  it("links failed Agent streams to a single unbilled log entry on both protocols", async () => {
    const row = await db.agent.create({
      data: {
        slug: tag + "-sse",
        kind: "HOSTED",
        name: tag,
        publisherId: admin,
        description: "test",
        endpointUrl: "https://agent.invalid",
        status: "APPROVED",
        healthStatus: "ok",
        protocols: ["A2A"],
        streaming: true,
      },
    });
    const { agentQuote } = await import("../catalog");
    upstream.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(Response.json({}));
    const results = [
      await play({
        target: row.slug,
        revision: agentQuote(row).revision,
        cap: "0",
        maxTokens: undefined,
        stream: true,
      }),
      await send({ model: row.slug, stream: true }),
    ];
    for (const [index, response] of results.entries()) {
      expect(response.status).toBe(502);
      const id = response.headers.get("x-request-id");
      expect(id).toBeTruthy();
      expect(await records.requestDetail(userId, id!)).toMatchObject({
        target: row.slug,
        source: index ? "api" : "playground",
        streaming: true,
        outcome: "failed",
        ledger: [],
      });
    }
    expect(await db.invocation.count({ where: { agentId: row.id } })).toBe(2);
    expect(await funds()).toEqual(untouched);
  });
  it("serializes competing revisions and keeps older prices", async () => {
    const change = { ...config, expectedVersion: currentVersion, inputUsd: "0.80" };
    const outcomes = await Promise.all([publish(change, admin), publish(change, admin)]);
    expect(outcomes.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await play()).status).toBe(409);
    expect((await db.priceRevision.findUniqueOrThrow({ where: { id: revision } })).inputUsd.toFixed(2)).toBe(
      "0.50"
    );
    await publish({ action: "pause", id: model, expectedVersion: currentVersion + 1 }, admin);
    expect((await send()).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });
  it("separates first-key cohorts, actual attempts and first Agent completions in the report", async () => {
    const firstKey = new Date("2024-11-23T10:00:00.000Z");
    const at = (hours: number) => new Date(+firstKey + hours * 3_600_000);
    const read = () =>
      JSON.parse(
        execFileSync(
          process.execPath,
          ["scripts/activation-report.mjs", at(-2).toISOString(), at(48).toISOString()],
          {
            encoding: "utf8",
            env: { ...process.env, DATABASE_URL: url },
          }
        )
      );
    const before = read();
    const agent = await db.agent.create({
      data: { slug: tag + "-report", kind: "HOSTED", publisherId: admin, name: tag, description: tag },
    });
    for (const [created, completed, billedUsd, role] of [
      [0, 1, 0.0012, "user"],
      [0, 24, 0, "user"],
      [25, 26, 0, "user"],
      [0, 2, 0, "admin"],
      [0, 3, null, "user"],
    ] as const) {
      const { prefix, hashedKey } = (await import("@/lib/apikey")).generateApiKey();
      const person = await db.user.create({
        data: { name: tag, createdAt: at(-1), role, emailVerified: at(-0.5) },
      });
      const key = await db.apiKey.create({
        data: { prefix, hashedKey, userId: person.id, createdAt: at(created) },
      });
      const common = {
        apiKeyId: key.id,
        userId: person.id,
        status: 200,
        taskState: "completed",
        protocol: "OPENAI_COMPAT" as const,
      };
      await db.invocation.create({
        data: {
          ...common,
          modelId: model,
          billedUsd,
          source: "playground",
          createdAt: at(created + 0.5),
          finishedAt: at(completed),
        },
      });
      await db.invocation.create({ data: { ...common, agentId: agent.id, source: "api", createdAt: at(42) } });
    }
    // A refused request belongs in private history but never in the funnel.
    await db.user.update({ where: { id: userId }, data: { createdAt: at(-1) } });
    await db.apiKey.update({ where: { id: apiKeyId }, data: { createdAt: firstKey } });
    await db.invocation.create({
      data: {
        apiKeyId,
        userId,
        agentId: agent.id,
        source: "playground",
        protocol: "A2A",
        createdAt: at(1),
        status: 402,
        errorCode: "insufficient_credit",
        unitsBilled: 0,
      },
    });
    const after = read();
    expect(after.signupCohort.registrations - before.signupCohort.registrations).toBe(5);
    expect(after.signupCohort.meteredAttempt - before.signupCohort.meteredAttempt).toBe(4);
    expect(after.legacyAgentFirstCompleted - before.legacyAgentFirstCompleted).toBe(4);
    const a = after.firstGatewayKey24h,
      b = before.firstGatewayKey24h;
    expect(a.eligibleAfter24h - b.eligibleAfter24h).toBe(4);
    expect(a.completed - b.completed).toBe(2);
    expect(a.firstCompletion.paid - b.firstCompletion.paid).toBe(1);
    expect(a.firstCompletion.unverified - b.firstCompletion.unverified).toBe(1);
    expect(a.playground - b.playground).toBe(2);
    expect(JSON.stringify(after)).not.toContain(tag);
  });
  it("keeps a regular OpenRouter ID out of free-only mode even with a zero quote and estimated cost", async () => {
    const vendor = "vendor/regular";
    vi.stubEnv("TAKO_CUDDLER_ROUTES", JSON.stringify({ [vendor]: { region: "global", provider: "vendor" } }));
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-router");
    expect(
      await publish(
        {
          ...config,
          expectedVersion: currentVersion,
          inputUsd: "0",
          outputUsd: "0",
          route: {
            ...config.route,
            alias: "CUDDLER",
            region: "global",
            upstreamModel: vendor,
            inputCostUsd: "0",
            outputCostUsd: "0",
          },
        },
        admin
      )
    ).toMatchObject({ status: 200 });
    vi.stubEnv("TAKO_MODEL_PAID", "0");
    const { availableModels } = await import("../registry");
    expect((await availableModels(userId)).some((x) => x.model.id === model)).toBe(false);
    expect((await send()).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });
  it("settles a free OpenRouter stream once when the usage trailer repeats the assistant stop", async () => {
    vi.stubEnv("TAKO_MODEL_PAID", "0");
    const vendor = "z-ai/glm-5.3:free";
    vi.stubEnv("TAKO_CUDDLER_ROUTES", JSON.stringify({ [vendor]: { region: "global", provider: "decart/fp4" } }));
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-router");
    expect(
      await publish(
        {
          ...config,
          expectedVersion: currentVersion,
          inputUsd: "0",
          outputUsd: "0",
          route: {
            ...config.route,
            alias: "CUDDLER",
            upstreamModel: vendor,
            region: "global",
            inputCostUsd: "0",
            outputCostUsd: "0",
          },
        },
        admin
      )
    ).toMatchObject({ status: 200 });

    const counts = { prompt_tokens: 19, completion_tokens: 42, total_tokens: 61 };
    const stop = { index: 0, delta: { role: "assistant", content: "" }, finish_reason: "stop" };
    const frames = [
      { choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] },
      { choices: [stop] },
      { choices: [stop], usage: { ...counts, cost: 0, completion_tokens_details: { reasoning_tokens: 39 } } },
    ].map((frame) => `data: ${JSON.stringify({ id: "gen-fixture", ...frame })}\n\n`);
    upstream.mockResolvedValueOnce(new Response(frames.join("") + "data: [DONE]\n\n"));
    const fields = { stream: true, stream_options: { include_usage: true } };
    const headers = { "X-Tako-Free-Only": "1", "X-Tako-Max-USD": "0", "Idempotency-Key": randomUUID() };
    const response = await send(fields, headers);
    expect(response.status).toBe(200);
    const id = response.headers.get("x-request-id")!;
    const text = await response.text();
    expect(text).not.toContain("gen-fixture");
    const events = text.trim().split("\n\n");
    expect(events.pop()).toBe("data: [DONE]");
    expect(events.map((line) => JSON.parse(line.slice(6)))).toMatchObject([
      { choices: [{ delta: { content: "OK" }, finish_reason: null }], usage: null },
      { choices: [{ finish_reason: "stop" }], usage: null },
      { choices: [], usage: counts },
    ]);
    expect(text).not.toContain("reasoning_tokens");
    expect(text).not.toContain('"cost"');

    const replay = await send(fields, headers);
    expect(replay.status).toBe(409);
    expect(replay.headers.get("x-request-id")).toBe(id);
    expect(upstream).toHaveBeenCalledOnce();
    const saved = await db.invocation.findUniqueOrThrow({
      where: { id },
      include: { attempts: true, settlement: true, usage: true },
    });
    expect(saved).toMatchObject({
      attempts: [{ upstreamRef: "gen-fixture", firstByteMs: expect.any(Number) }],
      settlement: { state: "SETTLED" },
      usage: { verified: true, inputTokens: 19, outputTokens: 42 },
    });
    expect(saved.attempts[0].reportedCostUsd?.isZero()).toBe(true);
    expect(saved.billedUsd?.isZero()).toBe(true);
    expect(await funds()).toEqual(untouched);
  });
  it("routes the published Cuddler ID to one OpenRouter provider, then settles the public quote", async () => {
    const vendor = "openai/gpt-4o-mini";
    vi.stubEnv("TAKO_CUDDLER_ROUTES", JSON.stringify({ [vendor]: { region: "global", provider: "openai" } }));
    vi.stubEnv("OPENROUTER_API_KEY", "test-only-router");
    const version = (await db.gatewayModel.findUniqueOrThrow({ where: { id: model } })).version;
    expect(
      await publish(
        {
          ...config,
          expectedVersion: version,
          route: { ...config.route, alias: "CUDDLER", upstreamModel: vendor, region: "global" },
        },
        admin
      )
    ).toMatchObject({ status: 200 });
    upstream.mockResolvedValueOnce(
      Response.json(
        { ...reply, id: "gen-test", usage: { ...usage, cost: 0.00043215 } },
        { headers: { "x-request-id": "edge-trace" } }
      )
    );
    const response = await send({}, { "X-Tako-Max-USD": "0.0026", Cookie: "siteCookie=local-test" });
    expect(response.status).toBe(200);
    const [url, request] = upstream.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(request.headers.Authorization).toBe("Bearer test-only-router");
    expect(request.redirect).toBe("error");
    expect(JSON.stringify(request.headers)).not.toContain("siteCookie");
    expect(JSON.stringify(request.headers)).not.toContain(secret);
    expect(JSON.parse(request.body)).toEqual({
      model: vendor,
      stream: false,
      messages: payload.messages,
      max_tokens: 1000,
      provider: {
        only: ["openai"],
        allow_fallbacks: false,
        require_parameters: true,
        data_collection: "deny",
        max_price: { prompt: 0.3, completion: 1, request: 0 },
      },
    });
    const publicBody = await response.json();
    expect(publicBody.model).toBe(model);
    expect(publicBody.usage).toEqual(usage);
    const invocationId = response.headers.get("x-request-id")!;
    const attempt = await db.routeAttempt.findFirstOrThrow({ where: { invocationId } });
    expect(attempt.upstreamRef).toBe("gen-test");
    expect(attempt.reportedCostUsd?.toFixed(8)).toBe("0.00043215");
    expect(await records.requestDetail(userId, invocationId)).toMatchObject({
      target: model,
      region: "global",
      settlement: "SETTLED",
      ledger: [{ amountUsd: "-0.001200" }],
    });
    vi.stubEnv("TAKO_CUDDLER_ROUTES", JSON.stringify({ [vendor]: { region: "global", provider: "other" } }));
    expect((await send()).status).toBe(404);
    vi.stubEnv("TAKO_CUDDLER_ROUTES", "{}");
    expect((await send()).status).toBe(404);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(await funds()).toEqual(charged);
  });
});
