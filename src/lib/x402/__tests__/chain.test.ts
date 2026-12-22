import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, pad, parseAbi, toHex, type Hex } from "viem";
import { chainReader, type Authorization } from "@/lib/x402/chain";
import { X402_NETWORKS } from "@/lib/x402/config";

// The reader against a scripted JSON-RPC node. Everything it concludes decides whether a
// buyer counts as having paid, so each way a nonce can end up "used" is spelled out here.

const network = X402_NETWORKS.find((n) => n.testnet)!;
const abi = parseAbi([
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const payer: Hex = `0x${"a1".repeat(20)}`;
const payTo: Hex = `0x${"b2".repeat(20)}`;
const stranger: Hex = `0x${"c3".repeat(20)}`;
const nonce: Hex = `0x${"d4".repeat(32)}`;
const tx: Hex = `0x${"e5".repeat(32)}`;
const NOW = 1_800_000_000;
const HEAD = 5_000_000;
/** A minute after the claim. */
const SETTLED_AT = NOW - 540;
let blockSeconds: number;
const settledIn = () => HEAD - Math.round((NOW - SETTLED_AT) / blockSeconds);

const authorization: Authorization = {
  asset: network.usdc.address.toLowerCase(),
  payer,
  nonce,
  payTo,
  amount: BigInt(50_000),
  claimedAt: new Date((NOW - 600) * 1000),
  validBefore: new Date((NOW - 480) * 1000),
};

const log = (address: string, topics: unknown, data: Hex) => ({
  address,
  topics,
  data,
  blockNumber: toHex(settledIn()),
  blockHash: pad("0x1"),
  transactionHash: tx,
  transactionIndex: "0x0",
  logIndex: "0x0",
  removed: false,
});
const authorizationLog = (eventName: "AuthorizationUsed" | "AuthorizationCanceled") =>
  log(network.usdc.address, encodeEventTopics({ abi, eventName, args: { authorizer: payer, nonce } }), "0x");
const transferLog = (to: Hex, value: number, token: string = network.usdc.address) =>
  log(
    token,
    encodeEventTopics({ abi, eventName: "Transfer", args: { from: payer, to } }),
    encodeAbiParameters([{ type: "uint256" }], [BigInt(value)])
  );

let node: {
  chainId: number;
  time: number;
  used: boolean;
  used_logs: unknown[];
  canceled_logs: unknown[];
  receipt_logs: unknown[];
};
const calls: Array<{ method: string; params: unknown[] }> = [];

beforeEach(() => {
  blockSeconds = 2;
  node = { chainId: 84532, time: NOW, used: true, used_logs: [authorizationLog("AuthorizationUsed")], canceled_logs: [], receipt_logs: [transferLog(payTo, 50_000)] };
  calls.length = 0;
  vi.stubEnv("X402_BASE_SEPOLIA_RPC_URL", "http://node.test");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    calls.push({ method, params });
    const [usedTopic] = encodeEventTopics({ abi, eventName: "AuthorizationUsed" });
    const result = {
      eth_chainId: () => toHex(node.chainId),
      eth_getBlockByNumber: () => {
        const number = params[0] === "latest" ? HEAD : Number(params[0]);
        const timestamp = Math.floor(node.time - (HEAD - number) * blockSeconds);
        return { number: toHex(number), timestamp: toHex(timestamp), hash: pad("0x1"), transactions: [] };
      },
      eth_call: () => pad(node.used ? "0x1" : "0x0"),
      // Like the public nodes, this one searches no more than 200 blocks at once.
      eth_getLogs: () => {
        const [from, to] = [Number(params[0].fromBlock), Number(params[0].toBlock)];
        if (to - from >= 200) throw new Error("eth_getLogs is limited to a 200 range");
        if (settledIn() < from || settledIn() > to) return [];
        return params[0].topics[0] === usedTopic ? node.used_logs : node.canceled_logs;
      },
      eth_getTransactionReceipt: () => ({ transactionHash: tx, status: "0x1", blockNumber: toHex(settledIn()), logs: node.receipt_logs }),
    }[method as string]!();
    return Response.json({ jsonrpc: "2.0", id, result });
  });
});

const fate = async (changes: Partial<Authorization> = {}) => (await chainReader(network))({ ...authorization, ...changes });

describe("chainReader", () => {
  // Base Sepolia went from a block every two seconds to five a second.
  it.each([2, 1, 0.2])("finds the transaction that paid us with a block every %s seconds", async (seconds) => {
    blockSeconds = seconds;
    node.used_logs = [authorizationLog("AuthorizationUsed")];
    expect(await fate()).toEqual({ fate: "paid", txHash: tx });
  });

  it.each([2, 0.2])("searches the time the authorization was good for and little else, at %s seconds", async (seconds) => {
    blockSeconds = seconds;
    node.used_logs = [];
    await fate();
    const searches = calls
      .filter((c) => c.method === "eth_getLogs")
      .map((c) => c.params[0] as { fromBlock: Hex; toBlock: Hex; topics: Hex[] });
    expect(searches[0].topics.slice(1)).toEqual([pad(payer), nonce]);
    const secondsAgo = (block: Hex) => (HEAD - Number(block)) * seconds;
    const from = Math.max(...searches.map((s) => secondsAgo(s.fromBlock)));
    const to = Math.min(...searches.map((s) => secondsAgo(s.toBlock)));
    // From a minute before the claim, 600 seconds ago, to the expiry, 480 seconds ago.
    expect(from).toBeGreaterThanOrEqual(660);
    expect(to).toBeLessThanOrEqual(480);
    expect(from - to).toBeLessThanOrEqual(180 + 2 * 200 * seconds);
    // No gaps: each search starts where the one before it ended.
    const used = searches.slice(0, searches.length / 2);
    used.slice(1).forEach((s, i) => expect(Number(s.fromBlock)).toBe(Number(used[i].toBlock) + 1));
  });

  it("does not need many questions to find a payment from days ago", async () => {
    blockSeconds = 0.2;
    node.time = NOW + 5 * 86_400;
    node.used_logs = [];
    await fate();
    expect(calls.filter((c) => c.method === "eth_getBlockByNumber").length).toBeLessThan(60);
  });

  it("reads the authorization at the very block whose clock it compares", async () => {
    await fate();
    expect(calls.find((c) => c.method === "eth_call")!.params[1]).toBe(toHex(HEAD));
  });

  it.each([
    ["to someone else", () => [transferLog(stranger, 50_000)]],
    ["for another amount", () => [transferLog(payTo, 49_999)]],
    ["in another token", () => [transferLog(payTo, 50_000, stranger)]],
    ["without any transfer", () => []],
  ])("does not count a nonce spent %s as paid", async (_name, logs) => {
    node.receipt_logs = logs();
    expect(await fate()).toEqual({ fate: "dead", reason: "authorization_used_elsewhere" });
  });

  it("does not count a cancelled authorization as paid", async () => {
    node.used_logs = [];
    node.canceled_logs = [authorizationLog("AuthorizationCanceled")];
    expect(await fate()).toEqual({ fate: "dead", reason: "authorization_canceled" });
  });

  it("stays undecided when the nonce is used but no transaction is found", async () => {
    node.used_logs = [];
    expect(await fate()).toMatchObject({ fate: "open" });
  });

  it("writes an unused authorization off only once the chain is past its expiry", async () => {
    node.used = false;
    const validBefore = new Date(NOW * 1000);
    node.time = NOW - 1;
    expect(await fate({ validBefore })).toMatchObject({ fate: "open" });
    node.time = NOW;
    expect(await fate({ validBefore })).toEqual({ fate: "dead", reason: "authorization_expired" });
  });

  it("refuses a node that serves another chain", async () => {
    node.chainId = 8453;
    await expect(chainReader(network)).rejects.toThrow("serves chain 8453");
  });

  it("throws rather than answers when the node is down", async () => {
    vi.stubGlobal("fetch", async () => new Response("bad gateway", { status: 502 }));
    await expect(chainReader(network)).rejects.toThrow();
  });
});
