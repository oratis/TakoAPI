import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cdpJwt } from "@/lib/cdpJwt";

describe("cdpJwt", () => {
  const request = { uris: ["POST api.cdp.coinbase.com/platform/v2/x402/settle"] };
  const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());

  it("signs with an Ed25519 secret, for this one request and two minutes", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const { d, x } = privateKey.export({ format: "jwk" });
    const keySecret = Buffer.concat([Buffer.from(d!, "base64url"), Buffer.from(x!, "base64url")]).toString("base64");
    const [header, claims, signature] = cdpJwt({ keyId: "key-id", keySecret }, request).split(".");
    expect(verify(null, Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    expect(decode(header)).toEqual({ alg: "EdDSA", kid: "key-id", typ: "JWT", nonce: expect.stringMatching(/^[0-9a-f]{32}$/) });
    const { iat, nbf, exp, ...rest } = decode(claims);
    expect(rest).toEqual({ sub: "key-id", iss: "cdp", ...request });
    expect([nbf - iat, exp - iat]).toEqual([0, 120]);
  });

  it("signs with a PEM secret whose newlines were escaped to fit an env variable", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString().replace(/\n/g, "\\n");
    const [header, claims, signature] = cdpJwt({ keyId: "k", keySecret: pem }, request).split(".");
    expect(decode(header).alg).toBe("ES256");
    const key = { key: publicKey, dsaEncoding: "ieee-p1363" as const };
    expect(verify("sha256", Buffer.from(`${header}.${claims}`), key, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("rejects a secret it cannot use without repeating it", () => {
    expect(() => cdpJwt({ keyId: "k", keySecret: "bm90LWEta2V5" }, request)).toThrow(/^(?!.*bm90)/);
  });
});
