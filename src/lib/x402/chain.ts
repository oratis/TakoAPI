import { createPublicClient, http, parseAbi, parseEventLogs, type Hex } from "viem";
import { eip3009ABI } from "@x402/evm";
import type { X402Network } from "./config";

// Reads from the chain what became of an authorization. Used by the reconciler only: the
// chain is the one source that knows even when the facilitator, or our own instance, went
// away mid-settlement.

export type Authorization = {
  asset: string;
  payer: string;
  nonce: string;
  payTo: string;
  /** Atomic units. */
  amount: bigint;
  claimedAt: Date;
  validBefore: Date;
};

export type AuthorizationFate =
  /** It paid us, in this transaction. */
  | { fate: "paid"; txHash: string }
  /** It can no longer pay us: expired unspent, cancelled, or spent on something else. */
  | { fate: "dead"; reason: string }
  | { fate: "open"; reason: string };

export type ReadAuthorization = (authorization: Authorization) => Promise<AuthorizationFate>;

const [authorizationUsed, authorizationCanceled] = parseAbi([
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
]);
const transferEvent = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

/** How far the clock that wrote `claimedAt` may be ahead of the chain's. */
const CLOCK_MARGIN_MS = 60_000;
/** The public Base nodes refuse to search more than 200 blocks at a time. */
const SEARCH_STEP_BLOCKS = BigInt(200);

/**
 * A reader for one network. Throws when the node cannot be reached or serves another chain:
 * no answer must never be mistaken for "not paid".
 */
export async function chainReader(network: X402Network): Promise<ReadAuthorization> {
  const client = createPublicClient({
    transport: http(process.env[network.rpc.env]?.trim() || network.rpc.publicUrl, { timeout: 10_000, retryCount: 2 }),
  });
  const chainId = await client.getChainId();
  if (chainId !== network.chainId) {
    throw new Error(`${network.rpc.env} serves chain ${chainId}, not ${network.chainId}`);
  }

  /**
   * Two blocks, at most one search step apart, with `time` between them. Found by asking
   * for their timestamps: the pace of the chain is no constant to calculate with. Base
   * Sepolia went from a block every two seconds to five a second.
   */
  const blocksAround = async (time: number, head: { number: bigint; timestamp: bigint }): Promise<[bigint, bigint]> => {
    const seconds = BigInt(Math.floor(time / 1000));
    if (head.timestamp <= seconds) return [head.number, head.number];
    const zero = BigInt(0);
    const stepBack = (from: bigint, blocks: bigint) => (from > blocks ? from - blocks : zero);
    const isBefore = async (blockNumber: bigint) => (await client.getBlock({ blockNumber })).timestamp < seconds;
    let after = head.number;
    let distance = SEARCH_STEP_BLOCKS;
    let before = stepBack(after, distance);
    while (before > zero && !(await isBefore(before))) {
      after = before;
      distance *= BigInt(2);
      before = stepBack(after, distance);
    }
    while (after - before > SEARCH_STEP_BLOCKS) {
      const middle = (before + after) / BigInt(2);
      if (await isBefore(middle)) before = middle;
      else after = middle;
    }
    return [before, after];
  };

  return async (authorization) => {
    const { asset, payer, nonce, payTo, amount, claimedAt, validBefore } = authorization;
    const address = asset as Hex;
    const head = await client.getBlock();
    // Asked about the same block whose clock is read below. Two separate "latest" answers
    // could straddle the settlement and make a paid authorization look expired and unused.
    const used = await client.readContract({
      address,
      abi: eip3009ABI,
      functionName: "authorizationState",
      args: [payer as Hex, nonce as Hex],
      blockNumber: head.number,
    });
    const headTime = Number(head.timestamp) * 1000;
    if (!used) {
      return headTime >= validBefore.getTime()
        ? { fate: "dead", reason: "authorization_expired" }
        : { fate: "open", reason: "authorization_unused" };
    }

    // "Used" is not "paid us": the buyer can cancel an authorization, or sign the same nonce
    // over to someone else. Find the transaction that used it and look at the transfer.
    const [earliest] = await blocksAround(claimedAt.getTime() - CLOCK_MARGIN_MS, head);
    const [, end] = await blocksAround(validBefore.getTime(), head);
    const find = async (event: typeof authorizationUsed | typeof authorizationCanceled) => {
      for (let fromBlock = earliest; fromBlock <= end; fromBlock += SEARCH_STEP_BLOCKS) {
        const stepEnd = fromBlock + SEARCH_STEP_BLOCKS - BigInt(1);
        const [log] = await client.getLogs({
          address,
          event,
          args: { authorizer: payer as Hex, nonce: nonce as Hex },
          fromBlock,
          toBlock: stepEnd < end ? stepEnd : end,
        });
        if (log) return log.transactionHash;
      }
      return null;
    };
    const usedBy = await find(authorizationUsed);
    if (!usedBy) {
      return (await find(authorizationCanceled))
        ? { fate: "dead", reason: "authorization_canceled" }
        : { fate: "open", reason: "transaction_not_found" };
    }

    const receipt = await client.getTransactionReceipt({ hash: usedBy });
    const transfers = parseEventLogs({ abi: transferEvent, logs: receipt.logs });
    const paidUs = transfers.some(
      (t) =>
        t.address.toLowerCase() === asset.toLowerCase() &&
        t.args.from.toLowerCase() === payer.toLowerCase() &&
        t.args.to.toLowerCase() === payTo.toLowerCase() &&
        t.args.value === amount
    );
    return paidUs
      ? { fate: "paid", txHash: receipt.transactionHash.toLowerCase() }
      : { fate: "dead", reason: "authorization_used_elsewhere" };
  };
}
