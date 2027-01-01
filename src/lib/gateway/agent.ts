import { newRpcId } from "@/lib/apikey";
import { agentQuote, canTestAgent } from "./catalog";
import { withinBudget } from "./prices";
import type { Principal } from "./settlement";

export type SessionGrant = {
  key: Principal;
  revision: string;
  cap: string;
};

// The same optional safeguards appear in API snippets and the playground.
// Never turn a caller's ceiling into permission for an external payment.
export function quoteChanged(
  row: Parameters<typeof agentQuote>[0] & { healthStatus?: string | null },
  headers: Headers
) {
  const revision = headers.get("x-tako-price-revision");
  const cap = headers.get("x-tako-max-usd");
  const free = headers.get("x-tako-free-only") === "1";
  if (!free && revision === null && cap === null) return false;
  const quote = agentQuote(row);
  return (
    row.healthStatus === "down" ||
    (free && quote.price.unit !== "free") ||
    (revision !== null && revision !== quote.revision) ||
    (cap !== null && (quote.price.amount === null || !withinBudget(quote.price.amount, cap)))
  );
}

export function agreesToQuote(row: Parameters<typeof canTestAgent>[0], grant: SessionGrant) {
  const { price, revision } = agentQuote(row);
  return (
    canTestAgent(row) &&
    revision === grant.revision &&
    price.amount !== null &&
    withinBudget(price.amount, grant.cap)
  );
}

export function agentMeter(row: Parameters<typeof agentQuote>[0], grant?: SessionGrant) {
  const { price, revision } = agentQuote(row);
  return {
    requestId: newRpcId(),
    source: grant ? "playground" : "api",
    priceRef: revision,
    quotedUsd: price.amount ?? undefined,
    collector: price.unit === "upstream" ? "upstream" : "platform",
  };
}
