import { defineConfig } from "@playwright/test";

// Black-box tests against a locally running server (default 127.0.0.1:8088). Start it with
// `npm run dev:local`; the web server block below does that when nothing is listening yet.
const port = process.env.ORCIE_PORT ?? "8088";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  webServer: {
    command: "npm run dev:local",
    cwd: "../..",
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { ORCIE_PORT: port, ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: ".data/e2e" },
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "phone", testMatch: /smoke\.spec\.ts/, use: { viewport: { width: 390, height: 844 } } },
  ],
});
