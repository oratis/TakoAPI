import type { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

// Which bucket a request is counted in. The counting itself is one SQL statement.

const { queryRaw } = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: queryRaw, $executeRaw: async () => 0 } }));

import { checkRateLimit } from "@/lib/ratelimit";

async function bucketOf(forwardedFor: string, perIp?: boolean): Promise<string> {
  const req = { headers: new Headers({ "x-forwarded-for": forwardedFor }) } as unknown as NextRequest;
  await checkRateLimit(req, { key: "verify", windowMs: 60_000, max: 30, perIp });
  return queryRaw.mock.lastCall![1];
}

beforeEach(() => {
  vi.stubEnv("TAKO_TRUSTED_PROXIES", undefined);
  queryRaw.mockResolvedValue([{ count: 1, retryAfterMs: 0 }]);
});

it("counts a caller in one bucket whatever address they claim", async () => {
  expect(await bucketOf("203.0.113.7")).toBe("verify:203.0.113.7");
  expect(await bucketOf("192.0.2.77, 203.0.113.7")).toBe("verify:203.0.113.7");
  expect(await bucketOf("192.0.2.78, 10.0.0.1, 203.0.113.7")).toBe("verify:203.0.113.7");
});

it("counts different callers apart, even when they claim the same address", async () => {
  expect(await bucketOf("192.0.2.77, 203.0.113.8")).toBe("verify:203.0.113.8");
});

it("leaves the address out when the key says who is limited", async () => {
  expect(await bucketOf("203.0.113.7", false)).toBe("verify");
});
