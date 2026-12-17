import { defineConfig } from "vitest/config";

// 15 s per test and hook (the default is 5 s): release runs load the machine and tests that start real processes (ffmpeg, a fake
// CLI) went past 5 s, holding 0.1.105-0.1.107. A deadline, not a speed. Tests that check timing keep their own explicit limits.
export default defineConfig({ test: { testTimeout: 15_000, hookTimeout: 15_000 } });
