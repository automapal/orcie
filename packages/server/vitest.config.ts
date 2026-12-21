import { defineConfig } from "vitest/config";

// The end-to-end suites start real listeners and a SQLite file each; under a loaded machine the
// default 5 s was too tight and produced timeouts that pass on re-run.
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 20_000 } });
// The three slowest end-to-end files (agent-limits, external-client, d148) raise their own limit to 60 s with vi.setConfig; a hang elsewhere shows after 20 s.
