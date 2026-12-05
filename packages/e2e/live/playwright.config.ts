import { defineConfig } from "@playwright/test";

// B3b photo-page check only (ci:docker, tools/ci-docker/jobs.sh): it needs a running browser sidecar, so it is not part of the
// ordinary e2e run. Each spec here starts its own server (live-server.mjs).
export default defineConfig({
  testDir: ".",
  testMatch: /\.spec\.ts$/,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [["list"]],
  use: { viewport: { width: 1280, height: 800 }, trace: "retain-on-failure" },
});
