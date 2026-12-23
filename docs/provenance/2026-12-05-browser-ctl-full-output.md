# browser/ctl-full-output (2026-12-05)

- Author: automapal-commander (Claude Code), from the step-2 real-Docker run on main 54fc8d3.
- Change: `packages/browser/src/ctl.mjs` no longer calls `process.exit()` after writing its answer, so answers over 64 KB (every screenshot) reach the server whole. Two unit tests in `packages/server/test/browser/browser-sidecar.test.ts`.
- Sources: our own code only.
- Second and third commits: `tools/ci-docker/jobs.sh` browser-live judges the engine's label from a one-shot `cat` container AND what the real sidecar did (`State.ExitCode`), through `live_sidecar_verdict` in `live-attr.sh` (D60 as amended by QA and the lead): host only is `unconfined` + exit 78; green is enforce + a running sidecar reading enforce; everything else is red. Cases in `apparmor-profile.test.ts`.
