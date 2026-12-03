import { defineConfig } from "vitest/config";

// The end-to-end suites start real listeners and a SQLite file each; under a loaded machine the
// default 5 s was too tight and produced timeouts that pass on re-run.
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 20_000 } });
