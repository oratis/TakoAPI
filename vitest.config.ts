import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests mock Prisma. The *.db.test.ts suites use an isolated Postgres
// database in CI and skip locally when TEST_DATABASE_URL is absent.
// Gateway client tests use a loopback server without a live provider.
export default defineConfig({
  resolve: {
    // Mirrors the "@/*" -> "./src/*" path mapping in tsconfig.json.
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/__tests__/**/*.test.ts"],
    // Mock call history is reset between tests; implementations are set per test
    // so a leaked stub can't make an unrelated test pass.
    clearMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});
