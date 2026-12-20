import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/image/**"],
    globalSetup: ["test/global-setup.ts"],
    // Generous, for real-browser tests on a busy machine (several suites
    // at once): a passing test is no slower for it. Likewise expect.poll,
    // whose 1 s default fails there; a condition that holds returns at once.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    expect: { poll: { timeout: 10_000 } },
  },
});
