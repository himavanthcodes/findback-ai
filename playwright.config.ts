import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: "list",
  timeout: 60000,
  expect: {
    timeout: 12000,
  },
  use: {
    baseURL: "http://127.0.0.1:8093",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.PLAYWRIGHT_CHROME_CHANNEL
          ? { channel: process.env.PLAYWRIGHT_CHROME_CHANNEL }
          : {}),
      },
    },
  ],
  ...(process.env.PLAYWRIGHT_EXTERNAL_SERVER
    ? {}
    : {
        webServer: {
          command: "node node_modules/next/dist/bin/next start -p 8093",
          url: "http://127.0.0.1:8093/api/health",
          reuseExistingServer: true,
          timeout: 60000,
          env: {
            FINDBACK_LOCAL_DB_PATH: ".local-data/e2e-db.json",
            AUTH_SECRET: "playwright-e2e-test-secret-32-chars-min",
            ALLOW_LOCAL_STORAGE_IN_PROD: "true",
            GEMINI_API_KEY: "",
          },
        },
      }),
});
