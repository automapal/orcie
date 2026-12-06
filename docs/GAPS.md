# Gaps to close (owner, 2026-12-05)

Goals: (1) the new Orcie does everything the old one did, and looks as good; (2) everything in `docs/spec/` works end to end,
including collaboration between instances. Work does not stop until every row is **done**.

Rule: when you finish a row, take the next open row under your name, say so in one line in #automapal, and start. Book a `remind_me 30m` check while you work.

Status: **done** (on main, tested), **partial** (some of it on main), **missing**. When you finish a row, change its status
and add the commit in the same push. Take the next open row in your own area without waiting.

## 1. Parity with the old Orcie (list from orcie-commander; status checked against main by the lead)

| Area | Item | Status | Owner |
|---|---|---|---|
| Setup | One-command install, first-run setup, HR agent at start | done | commander |
| Setup | Fleet: `status`, `up`, `down` | done | commander |
| Setup | Fleet: `restart` that waits for idle agents, `logs`, `doctor`, `recreate` | done (`restart [--now] [--wait=S]`, `logs [-n N] [-f]`, `doctor`, `recreate <agent>|--all [--now]` in `cli/fleet.ts`; `fleet-cli.test.ts`, `fleet-routes.test.ts`) | commander |
| Setup | Autostart at login, watchdog | done on macOS (`orcie autostart on|off|status`: a per-install LaunchAgent running `orcie watch`, which starts Orcie, restarts it after 3 failed checks and leaves it down after `orcie down`; `autostart.test.ts`). Linux: a systemd user unit running `orcie watch`, by hand | commander |
| Setup | A second isolated stack for trials and tests | partial (acceptance stack, by hand) | commander |
| Agents | HR onboarding window: chat left, editable plan right, Hire | done: HR's chat beside the editable plan; HR fills it with `propose_plan` (a new plan opens the window and fills the fields it gives, read again after a reload; a plan from a tainted turn says to check it); skills and starting memory in the plan; Send posts it to HR, which hires (`app.test.tsx`, `hire-plan.test.ts`, `profile-ui.spec.ts` at 1280 and 390) | automapal-frontend-dev, automapal-backend-dev |
| Agents | Profile: role, instructions, model, browser, resource limits, manager | done | - |
| Agents | Profile: skills, starting memory, team | done in code, Mac hook run pending: `skills` and `startingMemory` on the profile (contract, store, PATCH and hire), framed into the agent's instructions as quoted reference lines only when set; Skills, Starting memory and Team in the Profile editor (`profile.test.ts`, `profiles.test.tsx`, `profile-ui.spec.ts` at 1280 and 390). HR's `hire_agent` takes both (`tools.test.ts` checks the schema's limits match the server's, `hiring.test.ts`). Missing: the Mac hook run for this `packages/agent` change, due before the next release | automapal-frontend-dev, automapal-backend-dev |
| Agents | Stop, restart, live model change, lay-off with confirm, archive | done | - |
| Agents | Per-agent disk limit on `/data` (sized volume or size-limited filesystem, Colima and Linux) | partial (sparse ext4 disks for /data, 20 GB, and the browser profile, 2 GB, on by default; `docs/design/disk-limit.md`, `agent-disks.test.ts`, real-Docker `agent-disks.docker.test.ts`. Per-agent sizes (10, 20 or 40 GB, `PUT /api/agents/:id/resources {diskGb}`, `disk-size.test.ts`) and the web field in Resources (use bar, size choice saved on its own, shrink warning, refusals in words; the size in the DM header; `apps/web/test/disk-size.test.tsx`, `resources-ui.spec.ts` at 1280 and 390). Missing: a Linux run) | automapal-commander, automapal-frontend-dev |
| Agents | Host Mac agents linked from tmux sessions | missing | orcie-backend-dev (after L2.3) |
| Tools | `remember`, `recall`, `read_room`, `send_message` (incl. `to`), `promise_*`, `remind_me`, `ask_owner`, vault | done | - |
| Tools | `report_status` | missing | automapal-backend-dev |
| Tools | `fetch_file`, `share_file` (D63) | done (D63 commit) | automapal-backend-dev |
| Tools | `watch-video` | partial: script and tests done (`packages/agent/bin/watch-video`); no ffmpeg in the agent image yet (apt was +158 MB; a pinned static build is next), transcript waits on the Whisper size decision | orcie-backend-dev |
| People | Public mode (L2.5): `__Host-` cookies, Host/Origin guard, relay-header client address | done on the server (commander, QA's design): `ORCIE_PUBLIC_HOST`/`ORCIE_PUBLIC_PORT` open a second loopback listener for the tunnel, told apart by its socket; exact Host and `https` Origin (also on websocket upgrades), duplicate Host and absolute URIs refused; an allow-list of browser routes (no local links, service-token, test, status, 2FA enrol/reset, peers or external agents); `CF-Connecting-IP` read there only; two-step required, enrolled only locally; one-time public links from `orcie public link`. `public-mode.test.ts`, `public-cli.test.ts`. Waits on QA's review | commander |
| Security | Audit viewer gaps: refused-write rows (`vault.refused`), same 404 for members on every owner-only route | missing (after L2.3) | orcie-backend-dev |
| Chat | Rooms, DMs, agent-to-agent chats | done | - |
| Chat | Reply threads | done (ThreadPanel; `thread-panel.test.tsx`, `threads.spec.ts`) | - |
| Chat | `@name` wakes, mention doesn't, reply wakes the asker, loop guard | done | - |
| Chat | Per-conversation URLs | done (`/c/:id`, `routes.test.ts`, used by `ui-live.spec.ts`) | - |
| Chat | Cmd/Ctrl+K search | done (FTS5 index with an insert trigger, filled from existing messages; `GET /api/search`; `search.test.ts`, `search-ui.spec.ts` at 1280 and 390) | orcie-frontend-dev |
| Chat | Typing indicators, live tool-activity bar | done | - |
| Memory | Journal, long-term memory, private chat knows what was said elsewhere | done | - |
| Browser | Live view, take control and hand back, floating window, screenshot fallback, browsing status | done | - |
| Browser | Floating window: corner resize, remembered position | done (f8c5418: top-left corner, 300 to 960 px, desktop; place and width remembered) | - |
| Browser | Browser help request (agent asks the owner to take over) | done: the web screen is done (a notice in every chat with the reason, a "Needs you" sidebar tag, one button to the agent's browser view with Take control; `browser-help-ui.spec.ts` against faked browser routes); the server side is on main too (`request_browser_help`, `browser-state.ts`); and the server-level test of a real turn calling `request_browser_help` (`browser-help-flow.test.ts`: the owner told once in the agent's chat with host and reason, the stream's browser states in order (help pending, owner holding, handed back), take and release over the routes, the waiting call returns the owner's note, audited without reason or note). Against a real browser sidecar (Mac, acceptance at `73f3242`, 2026-12-05): Answerer opened example.com and called `request_browser_help`; the chat showed the notice and "Needs you", the floating window showed the live page; Take control, Hand back; the agent got "handed your browser back" and carried on; audited `browser.help`, `browser.take`, `browser.release`. The note on Hand back has a visible label ("Note for <agent> (optional)") that stays while typing, and the status wraps so the mode, Expand and Close stay on its line at 1280 and 390, small or expanded; the note box has the full input height, and the mode label is text beside its dot (it had picked up the page's 8 px `.live` presence dot) (commander's acceptance follow-ups, 2026-12-06) | automapal-frontend-dev |
| People | Owner sign-in with 2FA | done | - |
| People | Member accounts, roles, grants (L2.3 done; L2.4 partial: post limits, display names, roster block and member budget (100 turns, 1M tokens a day; env ORCIE_MEMBER_TURNS_PER_DAY and ORCIE_MEMBER_TOKENS_PER_DAY) done; member threads/search, owner-set budget in the UI to do) | partial | orcie-backend-dev |
| Security | Taint rule, approvals, audit log, per-agent tokens, request guard | done | - |
| Security | Vault with redaction, switched on for agents (V1c, `VAULT_ENABLED`) | done (V1c `6a08fe3`, flag on `d6052a3`); Docker hook test passed on `30744ee`; Mac hook run (real Claude login) passed on acceptance `e9df5f2`, again on `9553625` after D63 images and D65, on `3c57eba` (hold cache-off `621f0b4`, stopped_vault; QA's second tab: an iana.org tab opened in an earlier turn could not be listed, selected or snapshotted while held, `tabs` refused), on `77f8979` (tool-call activity labels, the relay build fix; the browser hold also stopped a click to another host, ERR_TUNNEL_CONNECTION_FAILED), on `b0c64b2` (D67 fill guard in the browser sidecar: same refusals), on `09a2bcf` (dep `09a2bcf`, install env: npm i -g and pip install work as uid 501; same refusals), on `261a582` (dep `184c23c`, QA's fake-node test fix: same refusals; the iana.org click was held by the proxy, the page shown came from Chrome's cache), on `1f3e352` (dep `67735ef`, rest of D69 and the D71 fixes: same refusals; the browser proxy hold lets only the entry host through during the turn; a dummy Google entry reached Google's own "Couldn't find this account" with www.gstatic.com, play.google.com and accounts.youtube.com held), on `cee94d0` (dep `1f932f0`, D71: same refusals; turning sudo on for an agent with a grant warns 409 sudo_has_grants, then vault_get is refused vault_sudo and audited), on `6a2d0d2` (dep `566783c`, D69 socket hole: a background process started before vault_get is gone after it; Bash, Write, remember, share_file, example.org, navigate_back, evaluate and drag refused), on `99a9bce` (navigate_back, evaluate and drag refused; navigate, click, snapshot, ToolSearch allowed), on `73f3242` (dep `44841d4`, exact browser list: evaluate and drag refused; navigate, click, navigate_back, snapshot, ToolSearch allowed), on `4c9f011` (dep `8904b38`, D37 browser rules: evaluate refused, navigate to the entry host, snapshot and ToolSearch allowed; doctor --vault-leaks 0), on `64f7524` (dep `f5c0d5b`, doctor --vault-leaks: 0 found), on `16e4eb9` (no_site refusal `75219a4`: nothing handed out, the turn can still browse), on `d159d05` (vault_fill off for 0.0.78: the agent has no such tool; covers c09f39e tasks, 27bbcf6 stored wakes, c500fde), on `3fdbbe5` (after D67 vault_fill `c09f39e`: a real sign-in through vault_fill after browsing, and origin_mismatch on another host), on `f46f4b7` (after hire_agent profile fields `c500fde` and the macOS test fix), and on `196bdec` after D63 files, Profile, still_working, propose_plan and the vault prompt line (`cea4ef5`; share_file is refused after vault_get too): after `vault_get`, Bash, Write, remember and another host refused, the login's own host allowed, no secret in chat or log | lead, commander |
| Settings | Agents: the per-agent sudo switch (D71) on the page | done: one card per agent, like AI providers, with a switch (`role="switch"`) and its state in words ("No sudo", "Sudo on: can't use passwords"); turning it on for an agent holding grants lists them first (`agents-sudo.test.tsx`); checked at 1280 and 390 (PM's 0.0.86 note). The cloud Connect button now has the Settings button style | automapal-frontend-dev |
| Security | Code-hosting credential per agent or group, repo-scoped, read-only by default, exclusions (spec 02, scenario 29) | done (D66): `domain/code-host.ts`, vault kind `code_host`, `packages/agent/src/git-credential.ts` with the image's `/etc/gitconfig`, Passwords page. Repo scope and read/write are the token's own (fine-grained token, the page says so). Open: `gh` CLI not wired; Codex image has no git; the container reach check (07.6) is not built | lead |
| Autonomy | Reminders and promises | done | - |
| Autonomy | Automatic follow-up when an agent says work is still running | done (still_working wake stored across restarts; open-promise trigger tested; QA reviewed the first) | orcie-backend-dev (after L2.4) |
| Autonomy | Tasks, budgets | server done (queue, owner routes, task_next/task_add/task_finish tools; held tasks; 3 attempts); the owner page is built (`/tasks`: list, add, approve a held task, cancel, retry) | - |
| Other | Private API for a remote assistant (external agents, X) | done | - |
| Other | Public access through a tunnel (L2.5, C1) | server side done (see People: public mode); `orcie public on <name>`; the cloudflared tunnel waits on the owner (GoDaddy nameservers, `cloudflared tunnel login`) and QA's review | commander |
| Other | Mobile web view (390 px pass) | in progress | orcie-frontend-dev |
| Other | Page weight on a phone and the public address (lead's bundle ruling, 2026-12-06) | done: the build writes a brotli and a gzip copy beside each hashed `/assets/*` file and the server sends the best one the browser accepts (q-values honoured, `Vary: Accept-Encoding`, the packed file must lie under the web folder); hashed assets `public, max-age=31536000, immutable`, the page shell and icons `no-cache`, the API and downloads still `no-store`; signed out, the page loads only the sign-in screens (the app is a separate chunk loaded once there is a session). On the wire, signed out: 221 KB gzip before, 82 KB br JS + 14 KB br CSS after (95 KB gzip JS); signed in: App 108 KB br more (`static-files.test.ts`, `twofa.test.tsx`). On the public address (`GET /api/session` `publicAddress: true`) the live browser view asks noVNC for quality 3 and compression 6 (locally its defaults 6 and 2; `browser-live.test.ts`). The screenshot fallback asks for a thumbnail (`?w=320|480|960`, the smallest that fills the panel at the screen's pixel ratio): the sidecar scales and encodes it as JPEG quality 70, the server refuses any other width (400 `bad_width`) and keeps each agent's width 2 s, so several viewers cost one capture; no `w` is still the full PNG (`browser-routes.test.ts`). The sidecar change needs the browser image rebuilt | automapal-frontend-dev |
| Other | Markdown tables, copyable code blocks | partial (tables done; Copy button in progress) | orcie-frontend-dev |
| Other | Subscription sign-in for Claude and OpenAI | done | - |

## 2. Spec acceptance (`docs/spec/10-acceptance-scenarios.md`)

Filled by QA on 2026-12-05 from the test names on main, not by running each scenario. "partial" names what is missing in the owner column.

| Scenario | Status | Test | Owner |
|---|---|---|---|
| 1 owner names one agent; others see it next turn | done | server `routing.test.ts` (rooms) | - |
| 2 loop guard 12 / 10 / 25 with notice; owner resumes | done | `routing.test.ts` (room fan-out, wake rules, agent-pair limit, owner DM 25) | - |
| 3 thread reply leaves unread and last message alone | done | `server.e2e.test.ts` threads; e2e `threads.spec.ts`; web `stream-state.test.ts` | - |
| 4 message during a running turn: next turn, in order, none lost | done | `routing.test.ts` (scenario 4), scheduler | - |
| 5 restart mid-turn: nothing lost, turn retried | done | e2e `retry.spec.ts` S5; `turn-retry.test.ts` | - |
| 6 fact told in DM recalled in a room | done | `memory.test.ts` (L1 done-when); e2e `restart.spec.ts` | - |
| 7 member text never in memory, journal or recall | done | `members-scenarios.test.ts` (scenario 7), `routing.test.ts` | - |
| 8 tainted turn gets no memory block | done | `routing.test.ts` (member's message gets no memory block) | - |
| 9 forged speaker line shown as notice, not owner | done | `members-scenarios.test.ts` (scenario 9), `routing.test.ts` | - |
| 10 body setting sender, taint or role rejected | done | `members-grants.test.ts` (body cannot name sender, role or taint), e2e `external.spec.ts` | - |
| 11 member can't see owner DM, access list, audit, requests, tasks, vault, live view (404) | done: every owner route in the contract answers a member like an unknown route | `members-scenarios.test.ts` (scenario 11), `members-grants.test.ts`, e2e `people.spec.ts`, `browser-member.spec.ts` | - |
| 12 disabling a member ends their stream within seconds | done | e2e `people.spec.ts` scenario 12 | - |
| 13 tainted agent refused: vault, hire, reminders, promises, memory, rooms, upload, help, approvals; audited | partial: approval redemption fixed and tested; file upload waits on D63; browser help is open by D45 | `requests.test.ts` (scenarios 13, 14), `routing.test.ts`, `vault-tools.test.ts`, `browser-help.test.ts` | backend-dev (D63 upload gate) |
| 14 forged or missing conversation hint after a member message still refused | done | `requests.test.ts` (scenario 14) | - |
| 15 taint ends only after a newer owner message is handled | done | `routing.test.ts` (QA probe, batch cases, nothing else clears it), e2e `retry.spec.ts` taint | - |
| 16 owner routes need 2FA-passed owner session; others refused and audited | done | e2e `twofa.spec.ts`, `security.spec.ts`; `twofa.test.ts` | - |
| 17 five wrong 2FA codes lock, survives restart | done | e2e `twofa.spec.ts` scenario 17 | - |
| 18 public host: bad Host/Origin, duplicate Host, absolute URI refused | partial (local-only paths) | e2e `security.spec.ts` (scenario 18) | orcie-backend-dev (L2.5) |
| 19 member rate limits 20/min, 200/h survive restart | done | `members-limits.test.ts` (limits, restart, unit for the hourly window) | orcie-backend-dev |
| 20 agent can't answer, approve or read another's request | done | e2e `requests.spec.ts` S20 | - |
| 21 approval not redeemable twice, after 24 h, or for other text | done | e2e `requests.spec.ts` S21; `requests.test.ts` | - |
| 22 tainted request's answer is tainted | done | e2e `requests.spec.ts` S22 | - |
| 23 paused agent starts no turn; resume delivers | done | e2e `agent-limits.spec.ts`, `pause-ui.spec.ts`; `agent-limits.test.ts` | - |
| 24 at the action budget a running turn is cancelled, result dropped | done | e2e `agent-limits.spec.ts`; `agent-limits.test.ts` | - |
| 25 member-influenced task created held until approved | done: a task made in a tainted turn is blocked and held; retry never clears it | `tasks.test.ts` | - |
| 26 autonomy off refused on task routes | done: all three task tools refuse with autonomy_off, audited | `tasks.test.ts` | - |
| 27 hire via wizard; answers a DM; survives restart with memory | done | e2e `profile-ui.spec.ts` (wizard), `restart.spec.ts`; `app.test.tsx` | - |
| 28 lay-off keeps history readable | done | `server.e2e.test.ts` (lays off … keeps history) | - |
| 29 agent excluded from a code-host credential can't authenticate from its container | done (D66), through the turn path with the fake provider standing in for git's helper; the helper and the agent service tested against a real service | `code-host.test.ts`, `git-credential.test.ts`; e2e `codehost-ui.spec.ts` | QA: a real-Docker run with git against the code host |
| 30 server from another folder reports its own install's version; one status endpoint | partial | `server.e2e.test.ts` (status: version and build), `ops.test.ts` | QA: run from another folder |
| 31 hire relayed by another agent refused | done | e2e `scenario31.spec.ts`; `hiring.test.ts` | - |
| 32 deep link opens the right conversation after reload | done | e2e `ui-live.spec.ts`, `smoke.spec.ts`; web `routes.test.ts` | - |
| 33 markup in message text renders as text | done | e2e `smoke.spec.ts`, `profile-ui.spec.ts` | - |
| 34 owner message ending taint starts a fresh session | done | `routing.test.ts` (the owner ends it: fresh session) | - |
| 35 turn in a non-owner-readable conversation: no owner memory block, recall limited | partial: block suppressed (routing.test.ts, scenario 35); recall limits and QA's e2e to do | `routing.test.ts` | orcie-backend-dev + QA |
| 36 member sees only granted rooms | done | `members-grants.test.ts` (L2.3), `members-scenarios.test.ts` (room joined later) | - |
| 37 short unasked acknowledgement dropped | done | `routing.test.ts` (acknowledgements only when not asked) | - |
| 38 retried at most twice; agent told it is a retry | done | e2e `retry.spec.ts` S38; `turn-retry.test.ts` | - |
| 39 agent-to-agent chats don't change owner unread total | done | contract `contract.test.ts`; web `components.test.tsx` | - |
| 40 setup ends with the UI on the chosen port with or without a provider; none signed in shows provider_signed_out and the banner (D59) | done | `ops.test.ts` (setup and up finish signed out), `claude-signin.test.ts` (HR provider_signed_out), e2e `claude-signin-ui.spec.ts` (banner) | - |
| 41 provider A's agent never gets B's token; connected agent gets none; removed provider stops turns | partial | `agent-containers-provider.test.ts` (D46), `codex.test.ts`, `provider-models.test.ts` | QA: removed-provider case |
| 42 one session per conversation; DM fact reaches a room only via memory | done | `routing.test.ts` (separate session per conversation), `providers.test.ts` | - |
| 43 connected agent: own room session, only its conversations, tainted replies, owner consent to add | partial | e2e `external.spec.ts`; `external-agents.test.ts`, `external-client.test.ts` | QA: consent-to-add check |

## 3. Collaboration between instances

| Item | Status | Owner |
|---|---|---|
| C2 direct pairing over LAN/Tailscale (D44) | partial (check the two-machine run) | commander |
| C0 cloud registration and Google sign-in through the cloud (D40) | instance side built to the agreed C0 endpoints (backend): key list and assertion checks, jti store, code exchange with nonce, `/api/auth/cloud/callback`, registration (`GET /api/cloud`, `POST /api/cloud/register`, owner with two-step), test cloud in process. Off in a release until the cloud root key is pinned (`cloudSignIn` unset); still to do: the Settings screen (frontend), `orcie setup`/CLI step, removing the owner-supplied Google client once the cloud is live. The cloud itself waits on owner request #45 | backend, frontend |
| C0 cloud service `packages/cloud` (D70) | slice 1 built: name rules in `packages/contract`, key store (sealed signing keys, one-transaction run upload, versions only up), `GET /api/v1/keys`, `GET /api/v1/wrapping-key`, `PUT /api/v1/keys/lists`, per-IP rate limit, startup refusals (secret files not mode 600, in a repo, no real Google client). Registration built (`POST /api/v1/instances` + `complete`, round-trip tested with the instance's own client; approving waits on `/approve`). Name routes built (`POST /api/v1/names`, `/complete`, `GET /api/v1/names/{name}` for the relay on a pinned key `ORCIE_CLOUD_RELAY_PUBLIC(_FILE)`; 30-day hold, `name_changed`, nonce replay, 30 s window); `/approve` for names (`Names.approve`) waits on the Google step. `/signin` + Google (PKCE, state, nonce, `__Host-` flow cookie), `/approve` for registration and names (CSRF token, owner check), `POST /api/v1/signin/exchange` (signed, single-use 60 s codes, per-instance HMAC `sub`) built by automapal-backend-dev and tested end to end with the instance's client (`c0-real-cloud.test.ts`). Google console needs the redirect `https://orcie.automapal.com/auth/google/callback`. Hosting: Google e2-micro, waits on owner billing | orcie-backend-dev |
| C1 public tunnel `{namespace}.orcie.automapal.com` (D35, L2.5) | waits on owner request #45 | - |
| C3 shared agents, C4 network rooms | missing | after C2 |
