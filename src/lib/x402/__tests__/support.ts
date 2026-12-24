import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentPayload, PaymentRequired } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { getAddress, recoverTypedDataAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// A buyer and a facilitator for tests. The buyer is the official x402 client, so what it can
// pay for is what real clients can pay for. The facilitator checks signatures for real and
// keeps track of spent nonces, as the token contract does; only the chain is missing.

export const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
export const FACILITATOR_URL = "http://facilitator.test";

/** A wallet that exists for one test. The key is never written anywhere. */
export function newBuyer() {
  const account = privateKeyToAccount(generatePrivateKey());
  const http = new x402HTTPClient(new x402Client().register("eip155:*", new ExactEvmScheme(account)));
  return {
    address: account.address,
    http,
    /** Sign whatever the 402 asks for, as an x402 client does. */
    async pay(refusal: Response): Promise<PaymentPayload> {
      const required = http.getPaymentRequiredResponse((name) => refusal.headers.get(name));
      return http.createPaymentPayload(required);
    },
    /** Sign an authorization the official client would not, everything else being as asked. */
    async sign(
      required: PaymentRequired,
      changes: { to?: string; value?: string; validAfter?: number; validBefore?: number; chainId?: number } = {}
    ): Promise<PaymentPayload> {
      const accepted = required.accepts[0];
      const now = Math.floor(Date.now() / 1000);
      const authorization = {
        from: account.address,
        to: getAddress(changes.to ?? accepted.payTo),
        value: changes.value ?? accepted.amount,
        validAfter: String(changes.validAfter ?? 0),
        validBefore: String(changes.validBefore ?? now + accepted.maxTimeoutSeconds),
        nonce: generatePrivateKey(), // 32 random bytes
      };
      const signature = await account.signTypedData(
        typedData(authorization, accepted, changes.chainId ?? chainIdOf(accepted.network))
      );
      return { x402Version: 2, resource: required.resource, accepted, payload: { signature, authorization } };
    },
  };
}

export const paymentHeader = (payload: unknown) => Buffer.from(JSON.stringify(payload)).toString("base64");
export const readHeader = (res: Response, name: string) => {
  const value = res.headers.get(name);
  return value && JSON.parse(Buffer.from(value, "base64").toString("utf8"));
};

const chainIdOf = (network: string) => Number(network.split(":")[1]);

type Authorization = { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string };

function typedData(a: Authorization, accepted: PaymentRequired["accepts"][number], chainId: number) {
  return {
    domain: {
      name: String(accepted.extra.name),
      version: String(accepted.extra.version),
      chainId,
      verifyingContract: getAddress(accepted.asset),
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization" as const,
    message: {
      from: getAddress(a.from),
      to: getAddress(a.to),
      value: BigInt(a.value),
      validAfter: BigInt(a.validAfter),
      validBefore: BigInt(a.validBefore),
      nonce: a.nonce as Hex,
    },
  };
}

/** What `settle` does next. The last entry repeats. */
export type SettleMode =
  | "ok"
  | "pending" // sent, no confirmation: HTTP 500 with a transaction, as CDP answers it
  | "refused" // the wallet was emptied between verify and settle
  | "not-our-account" // CDP turns us away before it looks at the payment, in a format of its own
  | "reverted"
  | "resent" // lost track of what it sent and sent another, which reverts: the nonce is spent
  | "hang" // no answer at all
  | "lands-then-hangs"; // the worst case: paid, and nobody told us

export class MockFacilitator {
  calls = { verify: 0, settle: 0 };
  settleModes: SettleMode[] = ["ok"];
  verifyDown = false;
  /** Runs once, before the next verification is answered: what else happens in the meantime. */
  duringVerify: (() => Promise<unknown>) | null = null;
  /** `${payer}:${nonce}` of every authorization the chain has seen, with its transaction. */
  spent = new Map<string, string>();
  requests: Array<{ path: string; body: Record<string, unknown>; headers: Headers }> = [];

  /** Answer one facilitator request, or never. Usable behind a fetch stub or a real server. */
  async handle(path: string, body: Record<string, unknown>, headers: Headers): Promise<Response> {
    this.requests.push({ path, body, headers });
    const { paymentPayload, paymentRequirements } = body as {
      paymentPayload: PaymentPayload;
      paymentRequirements: PaymentRequired["accepts"][number];
    };
    const { authorization: a, signature } = paymentPayload.payload as { authorization: Authorization; signature: Hex };
    const key = `${a.from}:${a.nonce}`.toLowerCase();

    if (path.endsWith("/verify")) {
      this.calls.verify++;
      if (this.verifyDown) return new Response("upstream error", { status: 503 });
      const meanwhile = this.duringVerify;
      this.duringVerify = null;
      await meanwhile?.();
      const invalidReason = await this.problem(a, signature, paymentRequirements, key);
      return invalidReason
        ? Response.json({ isValid: false, invalidReason, payer: a.from }, { status: 400 })
        : Response.json({ isValid: true, payer: a.from });
    }

    this.calls.settle++;
    const mode = this.settleModes.length > 1 ? this.settleModes.shift()! : this.settleModes[0];
    const { network } = paymentRequirements;
    const failed = (errorReason: string, status: number, transaction = "") =>
      Response.json({ success: false, errorReason, transaction, network, payer: a.from }, { status });
    const tx = this.spent.get(key) ?? generatePrivateKey();
    switch (mode) {
      case "refused":
        return failed("insufficient_funds", 400);
      case "not-our-account":
        return Response.json({ errorType: "payment_method_required", errorMessage: "Add one" }, { status: 402 });
      case "reverted":
        return failed("settle_exact_failed_onchain", 400, tx);
      case "resent":
        return failed("invalid_exact_evm_transaction_failed", 400, generatePrivateKey());
      case "hang":
        return new Promise(() => {});
      case "lands-then-hangs":
        this.spent.set(key, tx);
        return new Promise(() => {});
      case "pending":
        this.spent.set(key, tx);
        return failed("settlement_pending", 500, tx);
      case "ok":
        this.spent.set(key, tx);
        return Response.json({ success: true, transaction: tx, network, payer: a.from });
    }
  }

  private async problem(a: Authorization, signature: Hex, req: PaymentRequired["accepts"][number], key: string) {
    if (this.spent.has(key)) return "invalid_payload";
    const signer = await recoverTypedDataAddress({ ...typedData(a, req, chainIdOf(req.network)), signature });
    if (signer.toLowerCase() !== a.from.toLowerCase()) return "invalid_exact_evm_payload_signature";
    if (a.to.toLowerCase() !== req.payTo.toLowerCase()) return "invalid_exact_evm_payload_recipient_mismatch";
    if (a.value !== req.amount) return "invalid_exact_evm_payload_authorization_value";
    if (Number(a.validBefore) < Date.now() / 1000 + 6) return "invalid_exact_evm_payload_authorization_valid_before";
    return null;
  }
}
