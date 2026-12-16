# D130: browser-help resume

Author: automapal-backend-dev-2. Status: design, for QA review before code.

## Problem
`request_browser_help` marks help pending, tells the owner, then waits up to `BROWSER_HELP_WAIT_S`. If the turn ends first (D45 tainted turn, a turn cap, the agent giving up), nothing is waiting. The owner's release (`POST /api/agents/:id/browser/release`) only releases the sidecar, audits and returns the view. The agent never runs again until someone writes to it.

## Design
`createBrowserHelp` keeps two per-agent maps:
- `open`: `{conversationId, why?}`, set when the request is made (first call only). `why` is stored only when the turn was untainted (D45: a tainted turn's words never reach the owner or any server line).
- `waiting`: count of in-flight `wait` calls.

It gains `resume(agentId, note?)`, called from the release route and from `noteBrowserState` when `helpPending` goes true to false (the owner cleared it another way, or the sidecar did):
1. No `open` entry: do nothing (a second signal is a no-op, so the route and the poll cannot both fire).
2. Delete the entry first (dedupe).
3. `waiting > 0`: do nothing more. The waiting call returns the owner's note and the turn carries on.
4. Otherwise (the turn ended): append a system line to `conversationId` and wake the agent there with `router.wakeIn(conversationId, [agentId])` (a system line alone does not wake).

Line: `The owner handed your browser back; carry on with: <why>`. Tainted request: `The owner handed your browser back; carry on with what you were doing.` The owner's note, if any, is appended as the owner's words, capped at `BROWSER_LIMITS.noteMax`, as the live result does.

The woken turn is a normal one: its taint comes from the router as for any wake (a wake never makes work cleaner, so a tainted conversation stays tainted). No new tool access.

Guards: wake only if the agent still belongs to the conversation and is not paused, held or signed out (`wakeIn` already refuses these; the test checks it). The entry is dropped if the agent is removed. In memory only: after a server restart the entry is lost and no wake happens (the pending state in the sidecar survives; the next `request_browser_help` call reopens it). Stated limit, not a bug.

## Files
`domain/browser-state.ts` (maps, `resume`), `adapters/http/server.ts` (route and `noteBrowserState` call it; wires `append` + `wakeIn`), test file `test/browser-help-resume.test.ts`. Touches the router only through the existing `wakeIn`; no change to `agent-tools`.

## Tests
1. Turn ended, release: one system line, one wake, request text in line.
2. Release while a wait is in flight: no line, no wake; the call returns the note.
3. Tainted request: line has no reason, and the reason is never stored.
4. Route plus poll transition both fire: one wake only.
5. Release with no open request: nothing.
6. Agent not a member / paused: no wake.
7. Mutation checks: drop the delete (dedupe test fails), drop the `waiting` check (test 2 fails), store `why` when tainted (test 3 fails).
