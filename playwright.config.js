// End-to-end suite against a real `wrangler pages dev` + local D1, exercising
// the app the way a browser actually would -- unlike test/*.test.js (vitest),
// which calls functions/_lib/*.js directly. Requires .dev.vars to exist
// locally (see .dev.vars.example) with ENVIRONMENT=development; each test
// authenticates as its own throwaway synthetic user via the X-Test-User-Email
// header (see functions/api/_middleware.js), never Eric's real DEV_USER_EMAIL
// identity, so tests can't collide with each other or with real local data.
import { defineConfig, devices } from "@playwright/test";
import { portFromEnv, reuseServer } from "./scripts/e2e-port.mjs";

// Port defaults to 8788; override with E2E_PORT. Locally, a server already on the
// port is reused only with E2E_REUSE_SERVER=1 (CI never reuses).
const port = portFromEnv("E2E_PORT", 8788);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run d1:migrate:local && npx wrangler pages dev public --port=${port}`,
    // `port` (a TCP check) rather than `url`: any existing listener, HTTP or silent, makes Playwright
    // refuse to start at once (before the D1 migration) instead of hanging on an HTTP probe.
    port,
    reuseExistingServer: !process.env.CI && reuseServer,
    timeout: 60_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
