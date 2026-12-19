import { defineConfig } from "vitest/config";

// Checks the built Docker image (see test/image/). Tests run in file order
// because the last one stops the container.
export default defineConfig({
  test: {
    include: ["test/image/**/*.test.ts"],
    sequence: { concurrent: false },
    testTimeout: 30_000,
  },
});
