import { defineConfig } from "vitest/config";

// The end-to-end suites start real listeners and a SQLite file each; under a loaded machine the
// default 5 s was too tight (a full run on a loaded host had tests at 18 s of the old 20 s) and produced timeouts that pass on re-run.
export default defineConfig({ test: { testTimeout: 60_000, hookTimeout: 60_000 } });
