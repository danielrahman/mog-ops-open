// Unit and route tests: the real Worker and Durable Object in workerd (miniflare), with local R2 and SQLite.
// Models and speech-to-text are fakes (MOG_FAKE_MODELS=1); the secrets below are test values, never real keys.
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          MOG_TOKEN: "test-token",
          ANTHROPIC_API_KEY: "test-anthropic-key",
          OPENAI_API_KEY: "test-openai-key",
          MOG_FAKE_MODELS: "1",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
