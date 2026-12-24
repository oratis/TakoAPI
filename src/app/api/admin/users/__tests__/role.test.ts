import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A session keeps the role it was given at sign-in. Neither money nor roles may be handed out
// on the strength of that alone.
const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  adminLog: { create: vi.fn() },
  requestLog: { create: vi.fn() },
}));
const adjustCredit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "me", role: "admin" } }) }));
vi.mock("@/lib/creditAdjustment", () => ({ adjustCredit }));

import { PATCH } from "../[id]/route";
import { POST as credit } from "../[id]/credit/route";

const params = { params: Promise.resolve({ id: "me" }) };
const request = (method: string, body: object) =>
  new NextRequest("https://takoapi.test/api/admin/users/me", { method, body: JSON.stringify(body) });
const routes = {
  role: () => PATCH(request("PATCH", { role: "admin" }), params),
  credit: () =>
    credit(
      request("POST", { amountUsd: 5, reason: "goodwill", requestId: "3f0c8a52-6d0e-4b0f-9f57-0b8f3c2f6f11" }),
      params
    ),
};

beforeEach(() => {
  db.user.update.mockReset().mockResolvedValue({ id: "me", email: "me@example.com", role: "admin" });
  adjustCredit.mockReset().mockResolvedValue({ status: "applied" });
  db.adminLog.create.mockResolvedValue({});
  db.requestLog.create.mockResolvedValue({});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe.each(Object.entries(routes))("%s", (_name, call) => {
  it("is refused to an admin who no longer is one", async () => {
    db.user.findUnique.mockResolvedValue({ id: "me", role: "user" });
    expect((await call()).status).toBe(403);
    expect(db.user.update).not.toHaveBeenCalled();
    expect(adjustCredit).not.toHaveBeenCalled();
  });

  it("is open to one who still is", async () => {
    db.user.findUnique.mockResolvedValue({ id: "me", role: "admin" });
    expect((await call()).status).toBe(200);
  });
});
