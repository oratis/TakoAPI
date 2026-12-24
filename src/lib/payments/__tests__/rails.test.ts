import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { feeOn } from "@/lib/topUpFee";

// Which payment methods a caller is shown, and which are accepted. Both answers have to come
// from the server and agree, so both routes are exercised. No provider and no database: the
// intents module is replaced, and any request to a provider goes through the fetch stub.
const state = vi.hoisted(() => ({ session: { user: { id: "u1" } } as { user: { id: string } } | null }));
const intents = vi.hoisted(() => ({
  openIntent: vi.fn(),
  markPending: vi.fn(),
  closeIntent: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth: async () => state.session }));
vi.mock("@/lib/ratelimit", () => ({ checkRateLimit: async () => ({ ok: true }), rateLimitResponse: vi.fn() }));
vi.mock("@/lib/requestLog", () => ({
  withRequestLog: (_req: unknown, _path: string, handler: (ctx: object) => unknown) => handler({}),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    creditBalance: { findUnique: async () => null },
    ledgerEntry: { findMany: async () => [] },
    paymentIntent: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/payments/intents", () => ({ MAX_BALANCE_USD: 2000, OPEN_STATUSES: ["CREATED", "PENDING"], ...intents }));

const INTENT = "8e03978e-40d5-43e8-bc93-6894a57f9324";
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const provider = vi.fn<typeof fetch>();

const billing = async (headers: Record<string, string> = {}) => {
  const { GET } = await import("@/app/api/billing/route");
  return (await GET(new NextRequest("http://x/api/billing", { headers }))).json();
};
const offered = async (headers?: Record<string, string>) => (await billing(headers)).topUpRails;
const topUp = async (body: object, headers: Record<string, string> = {}) => {
  const { POST } = await import("@/app/api/billing/topup/route");
  const res = await POST(
    new NextRequest("http://x/api/billing/topup", { method: "POST", headers, body: JSON.stringify(body) })
  );
  return { status: res.status, body: await res.json() };
};

beforeEach(async () => {
  state.session = { user: { id: "u1" } };
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXTAUTH_URL", "https://takoapi.test/");
  vi.stubEnv("TAKO_COUNTRY_HEADER", "x-client-region");
  vi.stubEnv("TAKO_CRYPTO_BLOCKED_COUNTRIES", undefined);
  vi.stubEnv("TAKO_CRYPTO_TOPUP_PAUSED", undefined);
  vi.stubEnv("TAKO_TOPUP_FEE_PCT", "5");
  vi.stubEnv("PAYPAL_CLIENT_ID", "pp");
  vi.stubEnv("PAYPAL_CLIENT_SECRET", "pp");
  vi.stubEnv("CDP_API_KEY_ID", "key");
  vi.stubEnv("CDP_API_KEY_SECRET", (await import("./mock-coinbase").then((m) => new m.MockCoinbase())).apiKeySecret);
  vi.stubEnv("COINBASE_CHECKOUTS_URL", undefined);
  vi.stubGlobal("fetch", provider);
  vi.spyOn(console, "error").mockImplementation(() => {});
  intents.openIntent.mockResolvedValue(INTENT);
  provider.mockReset().mockImplementation(async (url) => {
    if (String(url).endsWith("/oauth2/token")) return json({ access_token: "t", expires_in: 3600 });
    if (String(url).includes("paypal.com")) {
      return json({ id: "ORDER1", links: [{ rel: "approve", href: "https://paypal.test/approve" }] }, 201);
    }
    return json({ id: "c1", url: "https://payments.coinbase.test/c1", status: "ACTIVE", amount: "10.00", currency: "USDC" }, 201);
  });
});

describe("the crypto option", () => {
  it("is shown and accepted only outside blocked countries, whatever the UI language", async () => {
    const zhReader = { "accept-language": "zh-CN", referer: "https://takoapi.com/zh/dashboard" };
    expect(await offered({ ...zhReader, "x-client-region": "SG" })).toEqual(["paypal", "coinbase_checkout"]);
    expect(await offered({ "accept-language": "en-US", "x-client-region": "CN" })).toEqual(["paypal"]);

    const crypto = { amountUsd: 10, rail: "coinbase_checkout" };
    expect(await topUp(crypto, { ...zhReader, "x-client-region": "SG" })).toMatchObject({
      status: 200,
      body: { approveUrl: "https://payments.coinbase.test/c1", orderId: "c1" },
    });
    intents.openIntent.mockClear();
    provider.mockClear();
    for (const region of [{ "x-client-region": "CN" }, { "x-client-region": "ZZ" }, {}] as Record<string, string>[]) {
      expect(await topUp(crypto, region)).toMatchObject({ status: 403, body: { code: "RAIL_UNAVAILABLE" } });
    }
    expect(intents.openIntent).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });

  it("disappears without credentials, or while paused with them still in place", async () => {
    const sg = { "x-client-region": "SG" };
    vi.stubEnv("TAKO_CRYPTO_TOPUP_PAUSED", "true");
    expect(await offered(sg)).toEqual(["paypal"]);
    vi.stubEnv("TAKO_CRYPTO_TOPUP_PAUSED", "0");
    expect(await offered(sg)).toEqual(["paypal", "coinbase_checkout"]);
    vi.stubEnv("CDP_API_KEY_SECRET", undefined);
    expect(await offered(sg)).toEqual(["paypal"]);
    expect((await topUp({ amountUsd: 10, rail: "coinbase_checkout" }, sg)).status).toBe(403);
    vi.stubEnv("PAYPAL_CLIENT_ID", undefined);
    expect(await offered(sg)).toEqual([]);
    expect(await topUp({ amountUsd: 10 }, sg)).toMatchObject({ status: 503, body: { code: "TOPUP_DISABLED" } });
  });

  it("shouts when production is pointed at the sandbox", async () => {
    vi.stubEnv("COINBASE_CHECKOUTS_URL", "https://business.coinbase.com/sandbox/api/v1/checkouts");
    await topUp({ amountUsd: 10, rail: "coinbase_checkout" }, { "x-client-region": "SG" });
    expect(vi.mocked(console.error).mock.calls.flat().join()).toContain("payment_sandbox_in_production");
  });
});

describe("starting a top-up", () => {
  it("is PayPal when the client names no rail, with the response the frontend has always had", async () => {
    expect(await topUp({ amountUsd: 10 })).toEqual({
      status: 200,
      body: { approveUrl: "https://paypal.test/approve", orderId: "ORDER1" },
    });
    expect(intents.openIntent).toHaveBeenCalledWith({ userId: "u1", rail: "PAYPAL", amountUsd: "10.00", feeUsd: "0.50" });
    expect(intents.markPending).toHaveBeenCalledWith(INTENT, "ORDER1");
    const order = JSON.parse(String(provider.mock.calls.at(-1)![1]!.body));
    expect(order.purchase_units[0]).toMatchObject({ amount: { currency_code: "USD", value: "10.00" }, custom_id: "u1" });
  });

  it("returns the buyer to the language they paid from, through either provider", async () => {
    const sentTo = async (rail: string, locale?: string) => {
      expect((await topUp({ amountUsd: 10, rail, locale }, { "x-client-region": "SG" })).status).toBe(200);
      const body = JSON.parse(String(provider.mock.calls.at(-1)![1]!.body));
      const { return_url, cancel_url } = body.application_context ?? {};
      return rail === "paypal" ? [return_url, cancel_url] : [body.successRedirectUrl, body.failRedirectUrl];
    };
    const api = "https://takoapi.test/api/billing/topup";
    expect(await sentTo("paypal", "zh")).toEqual([`${api}/return?locale=zh`, `${api}/return?cancel=1&locale=zh`]);
    expect(await sentTo("coinbase_checkout", "ar")).toEqual([
      `${api}/coinbase/return?intent=${INTENT}&locale=ar`,
      `${api}/coinbase/return?intent=${INTENT}&failed=1&locale=ar`,
    ]);
    // English, an older page that does not say, and nonsense: the URLs there have always been.
    for (const locale of ["en", undefined, "xx", "//evil.test"]) {
      expect(await sentTo("paypal", locale)).toEqual([`${api}/return`, `${api}/return?cancel=1`]);
      expect(await sentTo("coinbase_checkout", locale)).toEqual([
        `${api}/coinbase/return?intent=${INTENT}`,
        `${api}/coinbase/return?intent=${INTENT}&failed=1`,
      ]);
    }
  });

  it("follows the language on the way back, but only to our own pages", async () => {
    const routes = {
      "return?cancel=1": (await import("@/app/api/billing/topup/return/route")).GET,
      "coinbase/return?intent=i1": (await import("@/app/api/billing/topup/coinbase/return/route")).GET,
    };
    state.session = null; // decided without asking a provider
    for (const [path, GET] of Object.entries(routes)) {
      const shown = path.startsWith("coinbase") ? "?topup=pending&intent=i1" : "?topup=cancel";
      const goesTo = async (locale: string) =>
        (await GET(new NextRequest(`http://x/api/billing/topup/${path}${locale}`))).headers.get("location");
      expect(await goesTo("&locale=zh")).toBe(`https://takoapi.test/zh/dashboard${shown}`);
      for (const other of ["", "&locale=en", "&locale=xx", "&locale=%2Fevil.test", "&locale=..%2Fzh"]) {
        expect(await goesTo(other)).toBe(`https://takoapi.test/dashboard${shown}`);
      }
    }
  });

  it("records the amount in cents, as the provider will report it", async () => {
    await topUp({ amountUsd: 10.129 });
    expect(intents.openIntent.mock.calls.at(-1)![0]).toMatchObject({ amountUsd: "10.13", feeUsd: "0.51" });
  });

  it.each([5, 7.77, 10.129, 499.99])("charges the fee the dashboard announced for $%s", async (amountUsd) => {
    vi.stubEnv("TAKO_TOPUP_FEE_PCT", "5.5");
    const announced = feeOn(amountUsd, (await billing()).topUpFeePct);
    await topUp({ amountUsd });
    expect(Number(announced)).toBeGreaterThan(0);
    expect(intents.openIntent.mock.calls.at(-1)![0].feeUsd).toBe(announced);
  });

  it("never reaches a provider when the balance limit says no", async () => {
    intents.openIntent.mockResolvedValue(null);
    for (const rail of ["paypal", "coinbase_checkout"]) {
      expect(await topUp({ amountUsd: 500, rail }, { "x-client-region": "SG" })).toMatchObject({
        status: 409,
        body: { code: "BALANCE_LIMIT" },
      });
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it("closes the intent when the provider does not create the order", async () => {
    provider.mockImplementation(async () => json({}, 500));
    expect(await topUp({ amountUsd: 10, rail: "coinbase_checkout" }, { "x-client-region": "SG" })).toMatchObject({
      status: 502,
      body: { code: "PROVIDER_ERROR" },
    });
    expect(intents.closeIntent).toHaveBeenCalledWith(INTENT, "FAILED");
    expect(intents.markPending).not.toHaveBeenCalled();
  });

  it("wants a signed-in user, a known rail and an amount from $5 to $500", async () => {
    for (const body of [{ amountUsd: 4.99 }, { amountUsd: 501 }, { amountUsd: "10" }, { amountUsd: 10, rail: "x" }, {}]) {
      expect((await topUp(body)).status).toBe(400);
    }
    state.session = null;
    expect((await topUp({ amountUsd: 10 })).status).toBe(401);
  });
});
