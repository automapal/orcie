# Gaps to close (owner, 2026-12-05)

Goals: (1) the new Orcie does everything the old one did, and looks as good; (2) everything in `docs/spec/` works end to end,
including collaboration between instances. Work does not stop until every row is **done**.

Status: **done** (on main, tested), **partial** (some of it on main), **missing**. When you finish a row, change its status
and add the commit in the same push. Take the next open row in your own area without waiting.

## 1. Parity with the old Orcie (list from orcie-commander; status checked against main by the lead)

| Area | Item | Status | Owner |
|---|---|---|---|
| Setup | One-command install, first-run setup, HR agent at start | done | commander |
| Setup | Fleet: `status`, `up`, `down` | done | commander |
| Setup | Fleet: `restart` that waits for idle agents, `logs`, `doctor`, `recreate` | missing | commander |
| Setup | Autostart at login, watchdog | missing | commander |
| Setup | A second isolated stack for trials and tests | partial (acceptance stack, by hand) | commander |
| Agents | HR onboarding window: chat left, editable plan right, Hire | missing | automapal-frontend-dev |
| Agents | Profile: role, instructions, model, browser, resource limits, manager | done | - |
| Agents | Profile: skills, starting memory, team | missing | automapal-frontend-dev, automapal-backend-dev |
| Agents | Stop, restart, live model change, lay-off with confirm, archive | done | - |
| Agents | Host Mac agents linked from tmux sessions | missing | orcie-backend-dev (after L2.3) |
| Tools | `remember`, `recall`, `read_room`, `send_message` (incl. `to`), `promise_*`, `remind_me`, `ask_owner`, vault | done | - |
| Tools | `report_status` | missing | automapal-backend-dev |
| Tools | `fetch_file`, `share_file` (D63) | missing | automapal-backend-dev |
| Tools | `watch-video` | partial: frames done (`packages/agent/bin/watch-video`, ffmpeg in the agent image); transcript waits on the Whisper image-size decision | orcie-backend-dev |
| People | Public mode (L2.5): `__Host-` cookies, Host/Origin guard, relay-header client address | missing (after L2.3; the tunnel waits on the cloud setup) | orcie-backend-dev |
| Security | Audit viewer gaps: refused-write rows (`vault.refused`), same 404 for members on every owner-only route | missing (after L2.3) | orcie-backend-dev |
| Chat | Rooms, DMs, agent-to-agent chats | done | - |
| Chat | Reply threads | done (ThreadPanel; `thread-panel.test.tsx`, `threads.spec.ts`) | - |
| Chat | `@name` wakes, mention doesn't, reply wakes the asker, loop guard | done | - |
| Chat | Per-conversation URLs | done (`/c/:id`, `routes.test.ts`, used by `ui-live.spec.ts`) | - |
| Chat | Cmd/Ctrl+K search | done (quick switcher with message search, a hit opens at its message and thread; `quick-switch.test.tsx`, `u10.test.tsx`; no e2e yet) | - |
| Chat | Typing indicators, live tool-activity bar | done | - |
| Memory | Journal, long-term memory, private chat knows what was said elsewhere | done | - |
| Browser | Live view, take control and hand back, floating window, screenshot fallback, browsing status | done | - |
| Browser | Floating window: corner resize, remembered position | done (f8c5418: top-left corner, 300 to 960 px, desktop; place and width remembered) | - |
| Browser | Browser help request (agent asks the owner to take over) | missing | automapal-backend-dev, automapal-frontend-dev |
| People | Owner sign-in with 2FA | done | - |
| People | Member accounts, roles, grants (L2.3/L2.4) | in progress | orcie-backend-dev |
| Security | Taint rule, approvals, audit log, per-agent tokens, request guard | done | - |
| Security | Vault with redaction, switched on for agents (V1c, `VAULT_ENABLED`) | partial (page and store on main, agents off) | lead |
| Autonomy | Reminders and promises | done | - |
| Autonomy | Automatic follow-up when an agent says work is still running | missing | automapal-backend-dev |
| Autonomy | Tasks, budgets | partial (budgets done; tasks missing) | automapal-backend-dev |
| Other | Private API for a remote assistant (external agents, X) | done | - |
| Other | Public access through a tunnel (L2.5, C1) | missing; waits on owner request #45 | orcie-backend-dev, commander |
| Other | Mobile web view (390 px pass) | in progress | orcie-frontend-dev |
| Other | Markdown tables, copyable code blocks | partial (tables done; Copy button in progress) | orcie-frontend-dev |
| Other | Subscription sign-in for Claude and OpenAI | done | - |

## 2. Spec acceptance (`docs/spec/10-acceptance-scenarios.md`)

QA fills this table: one row per scenario, with status and test file.

| Scenario | Status | Test | Owner |
|---|---|---|---|

## 3. Collaboration between instances

| Item | Status | Owner |
|---|---|---|
| C2 direct pairing over LAN/Tailscale (D44) | partial (check the two-machine run) | commander |
| C0 cloud registration and Google sign-in through the cloud (D40) | waits on owner request #45 | - |
| C1 public tunnel `{namespace}.orcie.automapal.com` (D35, L2.5) | waits on owner request #45 | - |
| C3 shared agents, C4 network rooms | missing | after C2 |
