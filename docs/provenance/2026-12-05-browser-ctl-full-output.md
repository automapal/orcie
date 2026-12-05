# browser/ctl-full-output (2026-12-05)

- Author: automapal-commander (Claude Code), from the step-2 real-Docker run on main 54fc8d3.
- Change: `packages/browser/src/ctl.mjs` no longer calls `process.exit()` after writing its answer, so answers over 64 KB (every screenshot) reach the server whole. Two unit tests in `packages/server/test/browser-sidecar.test.ts`.
- Sources: our own code only.
- Second commit: `tools/ci-docker/jobs.sh` browser-live first reads the label the engine gives a one-shot `cat` container with the sidecar's flags (since #106 the image itself exits 78 outside the profile, so docker-in-docker could no longer be read from the sidecar); only `orcie-browser (enforce)` starts the sidecar, whose own label must then read the same.
