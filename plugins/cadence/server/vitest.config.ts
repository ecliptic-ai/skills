import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: "./test/setup-cache.ts",
    environment: "node",
    testTimeout: 30_000, // alignment tests shell out to ffmpeg
  },
});
