import { Prisma } from "@prisma/client";
import type { PricingModel } from "@prisma/client";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { isAddress, zeroAddress } from "viem";
import { cryptoAllowedFrom } from "@/lib/cryptoAvailability";
import { bazaarExtension, type BazaarExtension, type EndpointExample } from "./bazaar";

// Pay-per-call with x402 (docs/09-web3-crypto-payments.md §5.2): what is switched on, and
// what one call to one agent costs under it.
//
// Every doubt resolves to "not offered". A half-configured service must keep answering the
// way it did before x402 existed, not take a payment it may be unable to settle.

export type X402Network = {
  /** CAIP-2 */
  id: "eip155:8453" | "eip155:84532";
  testnet: boolean;
  chainId: number;
  /** Circle's USDC, with the EIP-712 domain the buyer signs against. */
  usdc: { address: `0x${string}`; name: string; version: string };
  rpc: { env: string; publicUrl: string };
};

const BASE: X402Network = {
  id: "eip155:8453",
  testnet: false,
  chainId: 8453,
  usdc: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", name: "USD Coin", version: "2" },
  rpc: { env: "X402_BASE_RPC_URL", publicUrl: "https://mainnet.base.org" },
};

const BASE_SEPOLIA: X402Network = {
  id: "eip155:84532",
  testnet: true,
  chainId: 84532,
  usdc: { address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", name: "USDC", version: "2" },
  rpc: { env: "X402_BASE_SEPOLIA_RPC_URL", publicUrl: "https://sepolia.base.org" },
};

export const X402_NETWORKS: readonly X402Network[] = [BASE, BASE_SEPOLIA];

const CDP_FACILITATOR = "https://api.cdp.coinbase.com/platform/v2/x402";
const TESTNET_FACILITATOR = "https://x402.org/facilitator";

export type X402Config = {
  network: X402Network;
  payTo: `0x${string}`;
  facilitator: { url: string; cdp: { keyId: string; keySecret: string } | null };
};

// The configuration is read on every request; a problem with it is worth one line, not one each.
const reported = new Set<string>();
function reportOnce(severity: "ERROR" | "WARNING", message: string): void {
  if (reported.has(message)) return;
  reported.add(message);
  console.log(JSON.stringify({ severity, event: "x402_config", message }));
}
function notOffered(problem: string): null {
  reportOnce("ERROR", `x402 is enabled but not offered: ${problem}`);
  return null;
}

/**
 * Which facilitator may settle for us. The public one is for testing and takes no
 * credentials, so it is never an answer for mainnet, and neither is the override: a URL
 * left over from a test must not end up deciding whether real payments count as paid.
 */
function facilitatorFor(network: X402Network): X402Config["facilitator"] | null {
  const override = process.env.X402_FACILITATOR_URL?.trim();
  if (override) {
    if (!network.testnet) return notOffered("X402_FACILITATOR_URL is for testing and is refused on mainnet");
    // Without credentials: the CDP token is not for whatever answers at this address.
    return { url: override.replace(/\/$/, ""), cdp: null };
  }
  const keyId = process.env.CDP_API_KEY_ID?.trim();
  const keySecret = process.env.CDP_API_KEY_SECRET?.trim();
  if (keyId && keySecret) return { url: CDP_FACILITATOR, cdp: { keyId, keySecret } };
  if (!network.testnet) return notOffered("CDP_API_KEY_ID and CDP_API_KEY_SECRET are required on mainnet");
  return { url: TESTNET_FACILITATOR, cdp: null };
}

export const x402Enabled = () => /^(1|true)$/i.test(process.env.X402_ENABLED?.trim() ?? "");

/** The payment configuration, or null when x402 is off or cannot work as configured. */
export function x402Config(): X402Config | null {
  if (!x402Enabled()) return null;
  const inProduction = process.env.NODE_ENV === "production";
  const named = process.env.X402_NETWORK?.trim();
  // No default there: test USDC is free to anyone, so a forgotten variable would give paid
  // agents away.
  if (!named && inProduction) return notOffered("X402_NETWORK must be set in production");
  const id = named || BASE_SEPOLIA.id;
  const network = X402_NETWORKS.find((n) => n.id === id);
  if (!network) return notOffered(`unsupported X402_NETWORK '${id}'`);
  // Strict: a mixed-case address must carry a valid checksum. A typo here sends every
  // payment to a stranger.
  const payTo = process.env.X402_PAY_TO?.trim() ?? "";
  if (!isAddress(payTo) || payTo === zeroAddress) return notOffered("X402_PAY_TO is not a valid address");
  const facilitator = facilitatorFor(network);
  if (!facilitator) return null;
  if (network.testnet && inProduction) {
    // Legitimate on a staging service. On the real one it means paid agents are being served
    // for coins anyone can get for free.
    reportOnce("WARNING", `x402 accepts worthless test USDC on ${network.id}; set X402_NETWORK to ${BASE.id} for real payments`);
  }
  return { network, payTo, facilitator };
}

/** The configuration as it applies to this caller: null as well where crypto is not allowed. */
export function x402ConfigFor(headers: Headers): X402Config | null {
  const config = x402Config();
  return config && cryptoAllowedFrom(headers) ? config : null;
}

// Below the minimum the facilitator's fee and the gas eat the payment; above the maximum
// one call is worth more than an unrefundable, unconfirmed purchase should be.
export const MIN_PRICE_USD = new Prisma.Decimal("0.02");
export const MAX_PRICE_USD = new Prisma.Decimal("1.00");
const USDC_UNITS_PER_USD = 1_000_000;

/** How long the buyer's authorization stays valid. */
export const PAYMENT_WINDOW_SECONDS = 120;

export type PricedAgent = {
  id: string;
  slug: string;
  endpointUrl: string | null;
  pricingModel: PricingModel;
  unitPriceUsd: Prisma.Decimal | number | string | null;
};

/**
 * What one call costs in USD if it can be paid with x402, else null.
 *
 * PER_TOKEN is out because it is billed as one unit today (docs/09 §3.4): selling a single
 * payment for "tokens" would promise metering that does not exist.
 */
export function x402PriceUsd(
  agent: Pick<PricedAgent, "endpointUrl" | "pricingModel" | "unitPriceUsd">
): Prisma.Decimal | null {
  if (!agent.endpointUrl || agent.unitPriceUsd == null) return null;
  if (agent.pricingModel !== "PER_CALL" && agent.pricingModel !== "PER_TASK") return null;
  const price = new Prisma.Decimal(agent.unitPriceUsd);
  return price.gte(MIN_PRICE_USD) && price.lte(MAX_PRICE_USD) ? price : null;
}

/** One purchasable call: the requirements are rebuilt from the current price every time. */
export type PaymentOffer = {
  config: X402Config;
  agentId: string;
  agentSlug: string;
  priceUsd: Prisma.Decimal;
  resource: PaymentRequired["resource"];
  requirements: PaymentRequirements;
  extensions: { bazaar: BazaarExtension };
};

/** The endpoints a payment can buy a call to, and an example of such a call. */
const ENDPOINTS: Record<"message" | "chat", (slug: string) => EndpointExample & { path: string }> = {
  message: (slug) => ({
    path: `/v1/agents/${slug}/message`,
    body: { text: "Hello" },
    answer: {
      jsonrpc: "2.0",
      id: "1",
      result: {
        kind: "task",
        id: "task-1",
        status: { state: "completed" },
        artifacts: [{ artifactId: "1", parts: [{ kind: "text", text: "Hi, how can I help?" }] }],
      },
    },
  }),
  // The agent is named in the body, which a resource URL cannot say.
  chat: (slug) => ({
    path: `/v1/chat/completions?model=${encodeURIComponent(slug)}`,
    body: { model: slug, messages: [{ role: "user", content: "Hello" }] },
    answer: {
      object: "chat.completion",
      model: slug,
      choices: [{ index: 0, message: { role: "assistant", content: "Hi, how can I help?" }, finish_reason: "stop" }],
    },
  }),
};

// Ours, never the Host header: the buyer's payment names this URL, and a caller must not
// be able to choose it.
const ORIGIN = () => process.env.NEXTAUTH_URL?.replace(/\/$/, "") || "https://takoapi.com";

export function x402Offer(
  config: X402Config,
  agent: PricedAgent,
  endpoint: keyof typeof ENDPOINTS
): PaymentOffer | null {
  const priceUsd = x402PriceUsd(agent);
  if (!priceUsd) return null;
  const { usdc } = config.network;
  const { path, ...example } = ENDPOINTS[endpoint](agent.slug);
  return {
    config,
    agentId: agent.id,
    agentSlug: agent.slug,
    priceUsd,
    resource: {
      url: `${ORIGIN()}${path}`,
      // The publisher's own text stays out: this ends up in the buyer's payment records.
      description: `One call to the agent ${agent.slug} through TakoAPI`,
      mimeType: "application/json",
      serviceName: "TakoAPI",
    },
    requirements: {
      scheme: "exact",
      network: config.network.id,
      amount: priceUsd.mul(USDC_UNITS_PER_USD).toFixed(0),
      asset: usdc.address,
      payTo: config.payTo,
      maxTimeoutSeconds: PAYMENT_WINDOW_SECONDS,
      extra: { name: usdc.name, version: usdc.version },
    },
    extensions: { bazaar: bazaarExtension(example) },
  };
}
