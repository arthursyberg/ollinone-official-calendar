import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/image/**"],
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 15_000,
    hookTimeout: 60_000,
    // Real-browser tests wait on the page and the API with expect.poll;
    // its 1 s default fails on a busy machine (a save plus a reload can
    // take longer). A condition that holds returns at once either way.
    expect: { poll: { timeout: 10_000 } },
  },
});
