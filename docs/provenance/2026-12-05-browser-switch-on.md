# browser/switch-on (2026-12-05)

- Author: automapal-commander (Claude Code), on the lead's plan for the owner's browser: QA approved #106, step 2 passed on 54fc8d3 (real Docker, QA's five checks, accepted by QA), #110 fixed the screenshot fallback.
- Change: `BROWSER_AVAILABLE = true` in `packages/server/src/browser-flag.ts`. The owner can now switch an agent's browser on in Profile. Tests that pinned the hold now pin the switch: the hold itself is still tested with `browserAvailable: false` (server.e2e.test.ts), and browser.spec's "B2 held" block becomes "B2 on".
- Not in this change: D62 (on by default, on-demand start, idle stop), which follows in backend's PRs.
- Sources: our own code only.
