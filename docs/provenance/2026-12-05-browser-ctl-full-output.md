# browser/ctl-full-output (2026-12-05)

- Author: automapal-commander (Claude Code), from the step-2 real-Docker run on main 54fc8d3.
- Change: `packages/browser/src/ctl.mjs` no longer calls `process.exit()` after writing its answer, so answers over 64 KB (every screenshot) reach the server whole. Two unit tests in `packages/server/test/browser-sidecar.test.ts`.
- Sources: our own code only.
