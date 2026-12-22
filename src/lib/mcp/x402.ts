import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import type { ToolResult } from "./tools";

// Paying for a tool call. The gateway speaks x402 over HTTP headers and an MCP client speaks
// it inside the tool call; this translates between the two and decides nothing, so a call
// paid through MCP is checked, claimed and settled exactly like one paid over HTTP.
// See https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md

export const PAYMENT_META = "x402/payment";
export const PAYMENT_RESPONSE_META = "x402/payment-response";

/** The caller's payment as the gateway expects it. What is wrong with it is for the gateway to say. */
export function paymentHeaders(payment: unknown): Record<string, string> {
  return { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payment as PaymentPayload) };
}

/** The settlement the gateway reports, for the `_meta` of the result. */
export function settlementMeta(res: Response): Pick<ToolResult, "_meta"> {
  const header = res.headers.get("payment-response");
  if (!header) return {};
  try {
    return { _meta: { [PAYMENT_RESPONSE_META]: decodePaymentResponseHeader(header) } };
  } catch {
    return {}; // From an agent that charges for itself; the answer it comes with still counts.
  }
}

/**
 * The gateway's 402 as a tool result that an x402 client can pay, or null when it carries no
 * terms. The transport requires the same object twice, as data and as text.
 */
export function paymentRequiredResult(res: Response, body: string, paid: boolean): ToolResult | null {
  const header = res.headers.get("payment-required");
  if (!header) return null;
  let required;
  try {
    required = decodePaymentRequiredHeader(header);
  } catch {
    return null;
  }
  // Before a payment, say what the gateway says in words, such as the price and the balance:
  // the model reads this. After one, keep the code that says what was wrong with it.
  const structuredContent = { ...required, ...(!paid && detailOf(body)) };
  return {
    isError: true,
    structuredContent,
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    ...settlementMeta(res),
  };
}

function detailOf(body: string): { error: string } | undefined {
  try {
    const { detail } = JSON.parse(body);
    return typeof detail === "string" ? { error: detail } : undefined;
  } catch {
    return undefined;
  }
}
