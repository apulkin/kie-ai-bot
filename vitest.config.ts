import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { TEST_KEY } from "./test/fixtures.ts";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.example.jsonc" },
        miniflare: {
          // локальный workerd старше compatibility_date из шаблона
          compatibilityDate: "2026-08-01",
          bindings: {
            BOT_TOKEN: "test-token",
            ENCRYPTION_KEY: TEST_KEY,
            WEBHOOK_SECRET: "test-secret",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
