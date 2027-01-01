import { NextRequest } from "next/server";
import { authenticateApiKey, gatewayRateLimit } from "@/lib/apikey";
import { checkRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { availableModels } from "@/lib/gateway/registry";
import { privateJson } from "@/lib/gateway/access";

export async function GET(req: NextRequest) {
  const key = await authenticateApiKey(req.headers.get("authorization") || req.headers.get("x-api-key"));
  if (!key)
    return privateJson(
      { error: { type: "authentication_error", message: "Invalid or missing API key", param: null, code: null } },
      401
    );
  const limit = await checkRateLimit(req, {
    key: `gw:${key.id}`,
    windowMs: 60_000,
    max: gatewayRateLimit(key),
    perIp: false,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);
  const models = await availableModels(key.userId);
  return privateJson({
    object: "list",
    data: models.map(({ model }) => ({
      id: model.id,
      object: "model",
      created: Math.floor(model.createdAt.getTime() / 1000),
      owned_by: model.provider,
    })),
  });
}
