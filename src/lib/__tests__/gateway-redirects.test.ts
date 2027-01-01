import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import proxy from "@/proxy";

// The alias must resolve before passing through the locale middleware.
vi.mock("next-intl/middleware", () => ({ default: () => vi.fn() }));

it.each([
  ["/zh/login?next=%2Fzh%2Fplayground", "/zh/auth/signin?callbackUrl=%2Fzh%2Fplayground"],
  ["/en/register?returnTo=https%3A%2F%2Felsewhere.example", "/auth/signup?callbackUrl=%2F"],
  ["/account?ignore=x", "/profile"],
])("keeps %s on the configured public origin behind the deployment proxy", (path, expected) => {
  vi.stubEnv("AUTH_URL", undefined);
  vi.stubEnv("NEXTAUTH_URL", "https://takoapi.example");
  const req = new NextRequest("http://localhost:8080" + path, {
    headers: { "x-forwarded-host": "ignored.example", "x-forwarded-proto": "https" },
  });
  const response = proxy(req);
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe("https://takoapi.example" + expected);
});
