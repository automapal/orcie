import { defineConfig } from "@playwright/test";

// Black-box tests against a locally running server (default 127.0.0.1:8088). Start it with
// `npm run dev:local`; the web server block below starts a fresh one and fails if the port is busy (ORCIE_E2E_REUSE=1 opts back in).
const port = process.env.ORCIE_PORT ?? "8088";
// tools/e2e.sh gives each shard its own data folder (.data/e2e-s1 ...) and ports [automapal-orcie-be-2]. Only a name under
// .data/ that starts with e2e is taken, because the server block below deletes it; anything else falls back to .data/e2e.
const dataDir = /^\.data\/e2e(-[a-z0-9]+)?$/.test(process.env.ORCIE_E2E_DATA_DIR ?? "") ? process.env.ORCIE_E2E_DATA_DIR! : ".data/e2e";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  // QA, lead's ask: the 5 s default for expect and expect.poll failed four different specs only when another CI run shared the
  // machine (each passes alone). These are deadlines, not speeds: a passing check returns as soon as it holds. A spec that
  // claims a speed sets its own timeout.
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  webServer: {
    // A fresh data folder for every run, so a local run behaves like CI: stale e2e data (hire caps, agents, vault entries from
    // an earlier run) has caused false reds (lead, 2026-12-05). Only the e2e folder, and only when this block starts the server.
    command: `rm -rf ${dataDir} && npm run dev:local`,
    cwd: "../..",
    url: `http://127.0.0.1:${port}/api/health`,
    // Never reuse a server already on the port: a stale dev server gives false results. Playwright fails if the port is busy.
    reuseExistingServer: process.env.ORCIE_E2E_REUSE === "1",
    timeout: 120_000,
    env: { ORCIE_PORT: port, ORCIE_EXTERNAL_PORT: process.env.ORCIE_EXTERNAL_PORT ?? "7791", ORCIE_PEER_PORT: process.env.ORCIE_PEER_PORT ?? "7793", ORCIE_TEST_LOGIN: "1", ORCIE_TEST_MAX_AGENTS: "200", ORCIE_TEST_HIRES_PER_HOUR: "500", ORCIE_DATA_DIR: dataDir, ORCIE_HR: "1", ORCIE_DAILY_LIMITS: "1" },
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "phone", testMatch: /(smoke|provider-signin-ui|search-ui)\.spec\.ts/, use: { viewport: { width: 390, height: 844 } } },
  ],
});
