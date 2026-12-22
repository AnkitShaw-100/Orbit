import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the real frontend and a running Orbit API.
 *
 *   npm run e2e     everything that needs no account:
 *                     public  — signed-out pages and the public API
 *                     app     — signed-in screens, on a seeded session with the
 *                               private endpoints mocked (see e2e/support.js)
 *   E2E_EMAIL=… E2E_PASSWORD=… npm run e2e
 *                   also runs `live`, a genuine Supabase sign-in. Use a
 *                   dedicated test account.
 *
 * The API is expected on E2E_API_URL (default http://localhost:8080); start it
 * with `npm run dev` in backend/. The frontend is started here if not running.
 */
const API_URL = process.env.E2E_API_URL ?? "http://localhost:8080";
const PORT = Number(process.env.E2E_PORT ?? 5173);

export default defineConfig({
  testDir: "./e2e",
  // The landing page is a heavy canvas scene and the dev server compiles on
  // demand, so more than two browsers at once starve each other into timeouts.
  workers: 2,
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  metadata: { apiUrl: API_URL },
  projects: [
    {
      name: "public",
      testMatch: /(public|api)\.spec\.js/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "app",
      testMatch: /app\.spec\.js/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "live",
      testMatch: /live\.spec\.js/,
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
