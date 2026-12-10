import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: "list",
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:8091",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        channel: "chrome",
      },
    },
  ],
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 8091",
    url: "http://127.0.0.1:8091/api/health",
    reuseExistingServer: !process.env.CI,
    timeout: 60000,
    env: {
      FINDBACK_LOCAL_DB_PATH: ".local-data/e2e-db.json",
      AUTH_SECRET: "playwright-e2e-test-secret-32-chars-min",
      ALLOW_LOCAL_STORAGE_IN_PROD: "true",
    },
  },
});
