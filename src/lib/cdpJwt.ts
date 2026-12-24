import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";

// Bearer tokens for Coinbase's CDP keys, which both the Checkouts API and the x402
// facilitator take. Written out rather than taken from @coinbase/cdp-sdk, which brings
// wallets, Solana and a second viem along for these few lines.
// https://docs.cdp.coinbase.com/get-started/authentication/jwt-authentication

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * CDP secrets come in two forms: Ed25519 (the default) as base64 of the 32-byte seed
 * followed by the 32-byte public key, or a legacy ECDSA key in PEM, often pasted into an
 * environment variable with literal `\n`.
 */
function signingKey(secret: string): { alg: "EdDSA" | "ES256"; key: KeyObject } {
  if (secret.includes("-----BEGIN")) {
    return { alg: "ES256", key: createPrivateKey(secret.replace(/\\n/g, "\n")) };
  }
  const raw = Buffer.from(secret, "base64");
  if (raw.length !== 64) throw new Error("CDP_API_KEY_SECRET is neither a PEM key nor a 64-byte Ed25519 key");
  const jwk = {
    kty: "OKP",
    crv: "Ed25519",
    d: raw.subarray(0, 32).toString("base64url"),
    x: raw.subarray(32).toString("base64url"),
  };
  return { alg: "EdDSA", key: createPrivateKey({ key: jwk, format: "jwk" }) };
}

/**
 * A token that lives two minutes. `request` is the claim naming the one request it is good
 * for, "METHOD host/path"; the two APIs document it under different names.
 */
export function cdpJwt(
  credentials: { keyId: string; keySecret: string },
  request: { uri: string } | { uris: string[] }
): string {
  const { alg, key } = signingKey(credentials.keySecret);
  const now = Math.floor(Date.now() / 1000);
  const header = { alg, typ: "JWT", kid: credentials.keyId, nonce: randomBytes(16).toString("hex") };
  const claims = { sub: credentials.keyId, iss: "cdp", iat: now, nbf: now, exp: now + 120, ...request };
  const unsigned = `${base64url(header)}.${base64url(claims)}`;
  // JWS wants the raw r||s pair for ES256; Node's default is DER. Ed25519 has no such choice.
  const signature =
    alg === "EdDSA"
      ? sign(null, Buffer.from(unsigned), key)
      : sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `${unsigned}.${signature.toString("base64url")}`;
}
