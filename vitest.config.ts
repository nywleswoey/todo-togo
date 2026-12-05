import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Most test files boot their own PGlite (Postgres compiled to WASM).
    // Starting several of those at once exceeds a minute on a loaded machine
    // and fails tests that pass alone in a few seconds. One file at a time
    // keeps startup inside the ceiling below. The ceiling is for a hung test,
    // not an expected duration.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Next.js provides this alias at build time; stub it for node tests.
      "server-only": fileURLToPath(
        new URL("./test/server-only-stub.ts", import.meta.url),
      ),
    },
  },
});
