import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { x402Config } from "@/lib/x402/config";
import { classifySettlement, settlePayment, verifyPayment } from "@/lib/x402/facilitator";
import { PAY_TO } from "./support";

const TX = `0x${"ab".repeat(32)}`;

describe("classifySettlement", () => {
  it.each([
    // Proof that nothing was paid: the buyer may be asked again.
    ["FAILED", { errorReason: "insufficient_funds", statusCode: 400 }],
    ["FAILED", { errorReason: "kyt_risk_detected", statusCode: 403 }],
    ["FAILED", { errorReason: "invalid_exact_evm_payload_authorization_valid_before" }],
    ["FAILED", { errorReason: "settle_exact_failed_onchain", transaction: TX, statusCode: 500 }],
    ["FAILED", { errorReason: "invalid_exact_evm_transaction_failed", transaction: TX }],
    ["FAILED", { errorReason: "invalid_exact_evm_insufficient_balance", transaction: "" }],
    ["FAILED", { errorReason: "settle_exact_failed_onchain", statusCode: 400 }],
    // Anything that leaves room for the money having moved.
    ["PENDING", { errorReason: "invalid_exact_evm_transaction_failed", transaction: "" }], // sending it threw
    ["PENDING", { errorReason: "invalid_exact_evm_transfer_event_mismatch", transaction: TX }],
    ["PENDING", { errorReason: "settlement_pending", transaction: TX, statusCode: 500 }],
    ["PENDING", { errorReason: "settlement_pending", transaction: "" }],
    ["PENDING", { errorReason: "settle_exact_node_failure", statusCode: 400 }],
    ["PENDING", { errorReason: "invalid_exact_evm_verification_failed", statusCode: 400 }],
    ["PENDING", { errorReason: "transaction_confirmation_timed_out", statusCode: 400 }],
    ["PENDING", { errorReason: "a_code_from_the_future", transaction: TX, statusCode: 400 }],
    ["PENDING", { errorReason: "a_code_from_the_future", statusCode: 502 }],
    ["PENDING", {}],
  ])("%s: %o", (status, raw) => {
    expect(classifySettlement({ success: false, ...raw }).status).toBe(status);
  });

  it("does not record a success that names no transaction as settled", () => {
    expect(classifySettlement({ success: true, transaction: TX })).toEqual({ status: "SETTLED", txHash: TX });
    expect(classifySettlement({ success: true, transaction: "" }).status).toBe("PENDING");
  });
});

describe("requests to CDP", () => {
  beforeEach(() => {
    vi.stubEnv("X402_ENABLED", "true");
    vi.stubEnv("X402_PAY_TO", PAY_TO);
    vi.stubEnv("X402_NETWORK", undefined);
    vi.stubEnv("X402_FACILITATOR_URL", undefined);
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    vi.stubEnv("CDP_API_KEY_ID", "key-id");
    vi.stubEnv("CDP_API_KEY_SECRET", privateKey.export({ format: "pem", type: "pkcs8" }).toString());
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  const requirements = { scheme: "exact", network: "eip155:84532", amount: "20000", asset: "0x1", payTo: "0x2", maxTimeoutSeconds: 120, extra: {} } as const;
  const payload = { x402Version: 2, accepted: requirements, payload: {} };

  it("carry a token made out for the endpoint they go to", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const token = new Headers(init.headers).get("authorization")!.replace("Bearer ", "");
      seen.push(url, JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).uris[0]);
      return Response.json(
        url.endsWith("verify") ? { isValid: true } : { success: true, transaction: TX, network: "eip155:84532" }
      );
    });
    const config = x402Config()!;
    expect(await verifyPayment(config, payload, requirements, "0xpayer")).toEqual({ ok: true });
    expect(await settlePayment(config, payload, requirements)).toMatchObject({ status: "SETTLED" });
    const base = "api.cdp.coinbase.com/platform/v2/x402";
    expect(seen).toEqual([`https://${base}/verify`, `POST ${base}/verify`, `https://${base}/settle`, `POST ${base}/settle`]);
  });

  it.each([
    ["rejected credentials", () => new Response("unauthorized", { status: 401 })],
    ["our metadata being refused", () => Response.json({ isValid: false, invalidReason: "invalid_bazaar_extension" }, { status: 400 })],
    ["an answer that is not one", () => Response.json({ hello: "world" })],
  ])("report %s as our problem, not the buyer's", async (_name, answer) => {
    vi.stubGlobal("fetch", async () => answer());
    expect(await verifyPayment(x402Config()!, payload, requirements, "0xpayer")).toMatchObject({ ok: false, kind: "unavailable" });
  });

  // The bodies are CDP's error format, which is not x402's: no `success`, no `errorReason`.
  it.each([401, 402, 429])("that settle nothing with a %d are not taken for a payment that may have been made", async (status) => {
    vi.stubGlobal("fetch", async () => Response.json({ errorType: "payment_method_required", errorMessage: "no" }, { status }));
    expect(await settlePayment(x402Config()!, payload, requirements)).toEqual({
      status: "FAILED",
      reason: `facilitator_refused_${status}`,
      txHash: null,
    });
  });

  it.each([408, 409, 500, 502, 504])("that are answered with a bare %d may have been carried out", async (status) => {
    vi.stubGlobal("fetch", async () => new Response("proxy error", { status }));
    expect(await settlePayment(x402Config()!, payload, requirements)).toMatchObject({ status: "PENDING" });
  });

  it("do not accept a signature that was checked for a different payer", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ isValid: true, payer: "0xSomeoneElse" }));
    expect(await verifyPayment(x402Config()!, payload, requirements, "0xpayer")).toMatchObject({ ok: false, kind: "invalid" });
  });
});
