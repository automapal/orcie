# tools/live-host-cmdline (2026-12-05)

- Author: `automapal-commander` (agent). First real run of D60's host check on main `54fa426`.
- `tools/browser-live-host.sh`: Chromium rewrites its process title, so a child's `/proc/<pid>/cmdline` is one space-separated string; the sandbox check now splits on NUL or space (it found 0 renderers before).
- `packages/e2e/live/photo.spec.ts`: "the live picture keeps changing" compared the first 4000 pixels, the top rows of the frame, which are Chromium's own tab strip and never change; it now compares 4000 pixels from the middle of the frame, inside the animated page.
- Sources: this repository only.
