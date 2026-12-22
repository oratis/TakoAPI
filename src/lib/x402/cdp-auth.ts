import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";

// The bearer token for Coinbase's CDP API: a JWT that names the one request it is good for
// and lives two minutes. Written out rather than taken from @coinbase/cdp-sdk, which brings
// wallets, Solana and a second viem along for these few lines.

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** CDP hands out Ed25519 secrets as base64 (seed followed by public key) and older ECDSA ones as PEM. */
function privateKey(secret: string): { key: KeyObject; alg: "EdDSA" | "ES256" } {
  if (secret.includes("BEGIN")) {
    // An env var often carries the PEM on one line, with its newlines escaped.
    return { key: createPrivateKey(secret.replace(/\\n/g, "\n")), alg: "ES256" };
  }
  const raw = Buffer.from(secret, "base64");
  if (raw.length !== 64) throw new Error("CDP_API_KEY_SECRET is neither a PEM key nor a 64-byte Ed25519 secret");
  const key = createPrivateKey({
    format: "jwk",
    key: {
      kty: "OKP",
      crv: "Ed25519",
      d: raw.subarray(0, 32).toString("base64url"),
      x: raw.subarray(32).toString("base64url"),
    },
  });
  return { key, alg: "EdDSA" };
}

export function cdpBearerToken(
  credentials: { keyId: string; keySecret: string },
  method: "GET" | "POST",
  url: string
): string {
  const { key, alg } = privateKey(credentials.keySecret);
  const { host, pathname } = new URL(url);
  const now = Math.floor(Date.now() / 1000);
  const header = { alg, kid: credentials.keyId, typ: "JWT", nonce: randomBytes(16).toString("hex") };
  const claims = {
    sub: credentials.keyId,
    iss: "cdp",
    uris: [`${method} ${host}${pathname}`],
    iat: now,
    nbf: now,
    exp: now + 120,
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature =
    alg === "EdDSA"
      ? sign(null, Buffer.from(input), key)
      : // JOSE wants the two raw 32-byte integers, not the DER that Node writes by default.
        sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
  return `${input}.${b64url(signature)}`;
}
