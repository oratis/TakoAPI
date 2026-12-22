// The x402 "bazaar" extension: describes the endpoint inside the 402, so that a client which
// has never heard of TakoAPI can compose a valid call. A facilitator that is handed the same
// description with a payment may also list the endpoint in its public directory.
//
// Written out by hand: the helper that builds it is in @x402/extensions, a package we have no
// other use for. The schema is the one the specification gives for a POST with a JSON body.
// https://github.com/x402-foundation/x402/blob/main/specs/extensions/bazaar.md

export type EndpointExample = {
  /** A request body that works as it stands. */
  body: Record<string, unknown>;
  answer: Record<string, unknown>;
};

export type BazaarExtension = { info: Record<string, unknown>; schema: Record<string, unknown> };

export function bazaarExtension({ body, answer }: EndpointExample): BazaarExtension {
  const strings = { type: "object", additionalProperties: { type: "string" } };
  return {
    info: {
      input: { type: "http", method: "POST", bodyType: "json", body },
      output: { type: "json", example: answer },
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "http" },
            method: { type: "string", enum: ["POST", "PUT", "PATCH"] },
            bodyType: { type: "string", enum: ["json", "form-data", "text"] },
            body: { type: "object" },
            queryParams: strings,
            headers: strings,
          },
          required: ["type", "method", "bodyType", "body"],
          additionalProperties: false,
        },
        output: {
          type: "object",
          properties: { type: { type: "string" }, example: { type: "object" } },
          required: ["type"],
        },
      },
      required: ["input"],
    },
  };
}

/**
 * Whether the facilitator gets the description as well. Off unless asked for, because it is
 * a publication: CDP lists an endpoint in its directory at the first payment that carries
 * one. It also refuses payments whose description it finds malformed.
 */
export const bazaarListing = () => /^(1|true)$/i.test(process.env.X402_BAZAAR_LISTING?.trim() ?? "");
