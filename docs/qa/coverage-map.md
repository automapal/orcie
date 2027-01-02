# Orcie design → e2e coverage map (origin/main @ c409b87, 2026-12-05)

_Built by automapal-qa-security from the specs, docs/design and ARCHITECTURE against the e2e tests on main `c409b87`. Statuses come from reading the code, not from a run. I checked these claims by hand: vault.spec 11/11 test.fail, VAULT_ENABLED and BROWSER_AVAILABLE false, features {requests,files} false, no e2e calls /api/peers, spec 01.4 says rooms are always parallel._
_Updated 2026-12-05 on main `9140cc5` for G1 (#49, #55) and C2 (#48): S20-S22, 05.1-05.4, U6, C2, 09.2._


Sources: docs/spec/00-10, docs/design/*.md, docs/ARCHITECTURE.md (v0.4). Tests: packages/e2e/tests/*.spec.ts (Playwright, real server, fake AI adapter, 1 worker; desktop project runs all specs, phone project runs only smoke + provider-signin-ui).
Status key: **covered** = an e2e test drives the user-visible flow and checks the outcome; **partly** = part of it in e2e, only unit/web tests, or a skip/expected-fail; **not covered** = no e2e test (NOT BUILT is noted where the server lacks it).

Facts on main that decide many rows:
- Registered but unhandled routes fall to `501 not_implemented`: `/api/search`, `/api/files*`, `/api/vault*`. `GET /api/session` returns `features: { requests: true, files: false }` (requests since G1, #49 `f9cdc61`).
- `VAULT_ENABLED = false` (vault-flag.ts); all 11 vault.spec tests and one external.spec test are `test.fail` ("V (vault) server not on main yet").
- `BROWSER_AVAILABLE = false` (browser-flag.ts): B2 held; the sidecar describe skips without Docker or a running sidecar.
- No task routes exist; no member grants exist ("grants come in L2.3"); no restart-retry logic in scheduler/turns; no public-mode host config; no FTS search; no disk quota; no watchdog; no host-session, connected-agent, apps or code-host credential code.
- Skip-able specs: containers, decoy, browser (sidecar), security "exposure" (non-loopback NIC), providers (2 tests, when every provider is signed in). Under D50 CI (`ORCIE_E2E_STRICT=1`) only `containers,browser` may skip.

## Spec 10: acceptance scenarios

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| S1 | Owner names one agent in room; only it replies | l1.spec: "separate sessions, memory only through the block, addressing, and no secret shown to the agent" | partly | Asserts only the named agent gets a turn; "other sees the exchange next turn" only in unit routing.test |
| S2 | No loop guard (D146): no pause at any streak length | none | partly | Unit only (routing.test "no loop guard": room 40, pair past 10, DM 30) |
| S3 | Thread reply leaves unread and last message unchanged | threads.spec: "scenario 3 over the API: a thread reply leaves lastSeq and lastMessageAt unchanged"; "thread panel: reply shows in the panel only, markup stays text, and the parent count goes up" | covered | Unread count itself not asserted (lastSeq/lastMessageAt are) |
| S4 | Message during a running turn handled next turn, in order | live.spec: "Stop ends a running turn, posts nothing from it, and the message is answered on the next turn" | partly | Only the stop path; a message arriving mid-turn (no stop) is unit only ("folds wakes during a turn into one follow-up") |
| S5 | Server restart mid-turn: nothing lost, turn retried | none | not covered | NOT BUILT (no retry logic); mid-turn block hook exists but no kill-during-turn test |
| S6 | DM fact recalled later in a room | l1.spec (above); restart.spec: "the DM resumes its provider session, and a note saved before the restart reaches a new room" | covered | Fake adapter: asserts memory block content, not a model answer (per spec 10 testability) |
| S7 | Member room text never in memory/journal/recall | none | partly | Unit only (routing.test "tainted messages are never journaled…"); members cannot post (L2.3 not built) |
| S8 | Tainted turn prompt has no memory block | none | partly | Unit only (routing.test "a turn handling a member's message gets no memory block…") |
| S9 | Forged speaker line from member shows as notice | profile.spec: "a forged profile set by the owner stays one quoted line per field inside the frame, and never in the turn prompt" | partly | Member path untestable (no member posts); neutralizing unit-tested (routing.test QA F1-F3) |
| S10 | Body setting sender, taint or role rejected | security.spec: "a write needs the anti-forgery token, a matching Origin and a closed body"; agents.spec: "agent bodies are closed and names follow the contract pattern" | covered | Owner session only; member body not testable yet |
| S11 | Member can't read owner DM, audit, requests, tasks, vault, live view | people.spec: "an approved member still gets no owner route: people, sessions, settings, approving or revoking"; "a new person starts pending: only their session and sign-out, everything else 403 pending" | partly | Requests/tasks/vault/live view not built; owner-DM 404 for a granted member not testable (no grants) |
| S12 | Disabling a member cuts live stream within seconds | people.spec: "scenario 12: disabling a member ends their live stream within 5 seconds and signs them out" | covered | - |
| S13 | Tainted agent refused vault, hire, reminders, memory, etc.; audited | vault.spec: "a tainted turn cannot get a secret" (test.fail) | partly | Unit only (routing.test gated tools refused and audited); no e2e source of taint except external replies/web |
| S14 | Forged/omitted conversation hint doesn't clear taint | none | partly | Unit only (routing.test "a member's message is always tainted, even if the caller says otherwise") |
| S15 | Taint ends only after newer owner message handled | none | partly | Unit only (routing.test "QA's probe…", "the owner ends it…") |
| S16 | Owner routes need 2FA-passed owner; others refused and audited | twofa.spec: "a session that has not passed 2FA gets 403 2fa_required with no data, no stream, and cannot re-enroll"; "the service token alone never stands in for an owner session"; people.spec member test | partly | Agent token on owner routes and the audit rows for refusals not asserted |
| S17 | Five wrong codes lock, survives restart | twofa.spec: "five wrong codes, then a correct code and a recovery code both get the same 429"; "the lock survives a restart, and lifts after the 15-minute window" | covered | - |
| S18 | Public host: bad Host/Origin/duplicate/absolute-URI refused | security.spec: "a forwarded, a tunnel-header or a public-Host request is not treated as local (scenario 18)" | partly | Public mode NOT BUILT (L2.5); only the local-only status route is checked |
| S19 | Member rate limits 20/min, 200/h survive restart | none | not covered | NOT BUILT (member posting) |
| S20 | Agent can't answer/approve/read another's request | requests.spec: "S20: check_request on another agent's request gets the same refusal as an unknown id"; "S20: use_approval on another agent's approved request is refused, and leaves the grant unused"; "S20: no agent tool answers, snoozes, dismisses or approves…"; 4 more S20 tests (owner session + CSRF, 404, 409 with no second message, 400 shapes) | covered | — |
| S21 | Approval single-use, 24 h, exact action text | requests.spec: "S21: approve, use once with the exact action text, a second use is refused…"; "S21: action text that differs by one byte…"; "S21: a grant used more than 24 hours after approval is refused"; "S21: an open approval left 24 hours is expired…" | covered | Held tasks clearing on approval is G6 (tasks not built) |
| S22 | Tainted request's answer message is tainted | requests.spec: "S22: a request asked in a tainted turn is tainted, and so is the owner's answer message" (a real WebFetch then ask_owner) | covered | — |
| S23 | Paused agent starts no turn; resume delivers missed | agent-limits.spec: "pause cancels the running turn and posts nothing; while paused nothing wakes it; resume answers once"; pause-ui.spec: "Pause all, banner everywhere, message kept, Resume answers it" | covered | - |
| S24 | At action budget running turn cancelled, result dropped | agent-limits.spec: "the action limit: a turn that goes over is cancelled with nothing posted; no turn starts after; one notice; raising wakes it" | covered | Token budget overshoot path not e2e |
| S25 | Member-influenced task created held until approved | none | not covered | NOT BUILT (no task routes) |
| S26 | Autonomy off refused on task routes | none | not covered | NOT BUILT |
| S27 | Hire via wizard; answers DM; survives restart with memory | profile-ui.spec: "Hire: the wizard writes the request into HR's message box; nothing is hired until it is sent; 'Just talk to HR' pre-fills"; scenario31.spec: "HR exists, pinned by role, and hires on the owner's own message in its DM"; restart.spec (both tests) | partly | Pieces in separate tests; no single wizard→hire→DM→restart→memory flow; the spec's interview wizard (live plan, Skip) is not what is built |
| S28 | Lay off keeps history readable | agent-menu.spec: "restart, then lay off with the typed name and an archive" | partly | History readability and "(retired)" author mark never asserted |
| S29 | Excluded agent can't authenticate to code host | code-host.test.ts, git-credential.test.ts, e2e codehost-ui.spec.ts | covered (fake provider as git helper; no real-Docker git run) | D66 |
| S30 | Status reports install's version+build only, any cwd | security.spec: "a local request gets version and build and nothing else" | partly | Checks key names only; values and "started from another folder" not tested (ops.test unit covers build labels) |
| S31 | Hire relayed by another agent refused | scenario31.spec: "a hire relayed by another agent is refused: it cannot post into HR's DM, and HR in the room refuses"; "HR in a room is refused, even when the owner asks there"; "an agent that is not HR cannot hire…"; "one turn hires at most 3…"; "the web route allows at most 10 hires an hour…" | covered | - |
| S32 | Deep link opens right conversation after reload | smoke.spec: "owner chats with the echo agent, reloads, and the console stays clean" | covered | `/c/:id/m/:n` only checks the list shows, not scroll/highlight |
| S33 | Markup in message text renders as text | smoke.spec: "markup in a message shows as text and never runs"; threads.spec thread-panel test | covered | - |
| S34 | Owner message ends taint: fresh session, member text neutralized | none | partly | Unit only (routing.test "the owner ends it: an owner-only batch starts a fresh session…") |
| S35 | Shared conversation gets no owner-only memory; recall scoped | none | not covered | Members/grants NOT BUILT; no unit test found for this rule |
| S36 | Member sees only explicitly granted rooms | none | not covered | NOT BUILT (L2.3) |
| S37 | Unasked short ack in room dropped | none | partly | Unit only (routing.test "drops NO_REPLY and bare acknowledgements…") |
| S38 | Restart-interrupted turn retried ≤2, told it's a retry | none | not covered | NOT BUILT |
| S39 | Agent-to-agent chats don't change owner unread | none | partly | Unit/web only (contract.test, components.test "leaves agent chats out of the owner's unread total") |
| S40 | Setup with one provider ends with UI up; none refuses | restart.spec: "agents, rooms, history, the event log and sign-ins survive down and up; a new service token is written" (runs `./orcie setup --fake`) | partly | Fake mode only; "no provider → refuse" is unit (ops.test) |
| S41 | Provider token isolation; removed provider's agents stop with notice | providers.spec: "provider_signed_out: set and cleared in the view and the stream, notice coded, nothing deleted"; "provider_signed_out while paused…" | partly | Token isolation unit only (agent-containers-provider.test D46). Connected agents: credential isolation in server connected-agents.test and d229-closing.test (d229 Built) |
| S42 | Two rooms + DM = three sessions; DM fact via memory only | l1.spec: "separate sessions, memory only through the block, addressing, and no secret shown to the agent" | covered | - |
| S43 | Connected agent sessions, consent, taint, held delivery | p229-consent-ui.spec; server connected-agents, d203-scenario43, d229-closing | covered | Server suites use a fake service (connectorSend); map in d229 Built |
| Testability hooks | Clock, restart harness, mid-turn block, fake adapter, test login | time.spec, twofa.spec, restart.spec, live.spec, security.spec "is refused for a request that is not local" | partly | Hooks exist and are used; "refuses public mode with test login on" not tested (public mode not built) |

## Spec 01: conversations and routing (items beyond the scenarios)

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 01.1 kinds/addresses | Owner DM, room, agent pair; stable bookmarkable addresses | smoke.spec "odd addresses show a fallback, not a crash or someone else's data" | partly | Agent-pair conversations and conversation origin not e2e |
| 01.2 message limits/notices | 8000-char member limit; notice visibility rules | security.spec "a retry with the same clientMessageId returns the same message and stores nothing new" | partly | Notice visibility to members untestable; limit not e2e |
| 01.3 delivery/turn prompt | Batched delivery, one worker per pair, why-woken note | live.spec Stop test (batched prompt contains both messages) | partly | Parallel pairs and why-woken note unit only |
| 01.4 addressing/NO_REPLY/draft revision | Asked vs mentioned, broadcast words, NO_REPLY, draft second pass | l1.spec addressing step | partly | Unit only for mentions, broadcast, NO_REPLY; draft revision: no test found |
| 01.6 threads | One-level threads, counts, 404 foreign parent | threads.spec (3 tests) | covered | Foreign-parent 404 and reply routing of agent answers not e2e |
| 01.7 send / DM-and-wait | Agent tools: async send, DM and wait | live.spec "an activity summary never carries message text or remembered text" (uses send_message) | partly | Delivery of send_message and DM-and-wait not asserted |
| 01.7b rooms lifecycle | Rename, archive, delete; agent chats section | none | partly | Web/unit only (u2.test "renames, sets the reply mode, and archives…"); delete not built/tested |
| 01.8 search | Full-text search with visibility, Ctrl+K | none | not covered | NOT BUILT (`/api/search` 501) |
| 01.8 unread/typing/live | Per-viewer unread, typing, filtered push stream | ui-live.spec "unread agrees everywhere: bold row, badge, page title, then the New divider when opened"; live.spec "a turn shows typing on and working…"; "a resuming client gets messages replayed, but no typing, agent status or activity" | covered | Member-side filtering not testable |
| 01.9 stop | Stop cancels turn, clears queue, posts nothing | live.spec Stop test; ui-live.spec "Stop in the header ends a held turn, and nothing from it is posted" | covered | - |

## Spec 02: agents and lifecycle

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 02.2 container agent | Isolated non-root container, token-checked service | containers.spec "every labelled agent container: not privileged, not root, read-only (sudo: D71 set), no capabilities (sudo: D71 set), own limits, loopback only"; "containers of different agents do not share a storage directory or a published port" | partly | Skips without Docker/running agents; suite runs fake runtime |
| 02.2 host session agent | Owner's terminal AI session linked as agent | none | not covered | NOT BUILT |
| 02.2 external agent | Remote client polls inbox (see X) | external.spec, external-ui.spec | covered | See X rows |
| 02.2 connected agent | Third-party agent via connector | p229-consent-ui.spec, p229-cards-ui.spec; server connected-agents, d229-* | covered | Generic HTTPS connector only; no vendor connector yet |
| 02.3 HR + hire rules | HR only hires; owner's clean message; caps | scenario31.spec (6 tests); profile.spec "HR sets a profile only when it hires…" | covered | Total-agent cap (40) unit only (hiring.test) |
| 02.3 interview wizard | Chat with HR beside live editable plan; Skip | profile-ui.spec "Hire: the wizard writes the request into HR's message box…" | partly | Built as a form that pre-fills HR's DM; live plan / Skip not built |
| 02.3 profile fields, managers | Role, team, manager (no loops), instructions… | profile-ui.spec (5 tests); org.spec "org chart lists every agent under You and opens the DM on click"; profile.spec (4 tests) | covered | Manager-loop refusal unit only (org-chart.test) |
| 02.4 stop/restart/model | Stop, Restart, live model change, Recreate | live.spec Stop; agent-menu.spec restart; resources-ui.spec "Resources: a Claude agent offers only Claude's models and switches between them" | partly | Recreate and startup reconciliation not e2e |
| 02.4 resources panel | CPU, memory live; disk quota; persisted | resources.spec (6 tests); resources-ui.spec (2 tests); restart.spec (resources survive) | partly | Disk quota NOT BUILT |
| 02.4 lay off | Typed name, archive first, history kept, notes retired | agent-menu.spec "restart, then lay off with the typed name and an archive"; external.spec rotate/revoke/lay-off test | partly | History kept, "(retired)" mark, archive listing, name reuse not asserted |
| 02.5 credentials | Own token; own provider token only; code-host optional | external.spec token tests; providers.spec | partly | Provider-token isolation unit only (D46); code-host credential NOT BUILT |
| 02.6 health/fleet/CLI | Health, stats, logs, shell, doctor, CLI commands | restart.spec (setup/up/down/signin) | partly | status/logs/restart/stats/doctor/autostart not e2e (several not built) |
| 02.7 failure behaviour | Failed turn notice; position advances on success | providers.spec "model reset: transient keeps the model…" | partly | Failed-turn notice + position rule unit only; restart retry NOT BUILT |

## Spec 03: memory and time

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 03.1 per-conversation sessions | One AI session per (agent, conversation), resumed | l1.spec; restart.spec memory test; profile.spec "an edit starts a fresh session on the next turn…" | covered | - |
| 03.2 journal/notes/block | Journal, notes, related and meanwhile in block | l1.spec; restart.spec memory test | partly | "meanwhile" (max 25) and related-message selection unit only (memory.test) |
| 03.3 remember/recall/read room | Tools scoped to own conversations; refused tainted | restart.spec (remember); live.spec (remember) | partly | recall/read_room scope unit only (agent-tools.test) |
| 03.3 promises | add/list/done/cancel, in memory block | reminders-ui.spec "reminders and promises show per agent; overdue is marked; a reminder can be cancelled" | partly | Promises in the next turn's block not e2e |
| 03.4 reminders | Delay or time; fires into DM; owner sees/cancels | reminders-ui.spec (above) | partly | Firing when due (built, server.ts fireDue) and survival across restart not e2e |
| 03.5 files | Owner uploads 25 MB, forced downloads, agent share | none | not covered | NOT BUILT (`/api/files` 501, `features.files: false`) |
| 03.5 upload quota (#84) | Bytes still arriving count against the stored caps (instance 5 GB, chat files 1 GB) | none (server: plugins/q170-inbound-quota-reserve; HTTP upload, agent file tools and peer fetch use uploadBudget) | partly | Unit/server only; the day's 200 MB inbound count still uses the claimed size (0 when none is claimed) [automapal-orcie-be-2] |
| 03.5 delete (#85) | Deleting a room removes its files' rows, bytes and held channel files | none (server: rooms/d85-room-delete, files/d85-orphan-file-bytes, files/q171-file-delete-audit) | partly | Unit/server only; a chat-pairing room drop leaves bytes to the 1h orphan sweep; message delete is text-only (D128), no files [automapal-orcie-be-3] |
| 03.6 search | Full-text index, visibility, CLI | none | not covered | NOT BUILT |
| 03.7 retention | History kept; retired notes kept | none | not covered | - |

## Spec 04: people, access and security

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 04.1 Google sign-in (via cloud, D40) | Code+PKCE, state, verified email, owner binding | google.spec (10 tests, e.g. "sign-in forgery: a callback started by the attacker signs nobody in…", "the owner email binds once to the first verified account…") | covered | Against a fake issuer, not the real cloud |
| 04.1 pending/approve/disable | New people pending; owner approves/disables | people.spec "a new person starts pending…"; "the owner sees people, approves one, and cannot change their own record" | covered | People UI not driven e2e |
| 04.1 sessions | Revoke cuts stream ≤5 s; ≤10 sessions; time limits | people.spec "the owner lists sessions and revokes one; its stream ends within 5 seconds"; time.spec "a session ends after 14 idle days…", "a session ends 30 days after sign-in…"; smoke.spec "a revoked session signs the page out and stops it sending" | partly | 10-session cap not e2e |
| 04.1 local sign-in link | Local one-time link, never through tunnel | security.spec "the one-time sign-in link…" (3 tests); time.spec "a sign-in link expires after ten minutes, and a fresh one still works" | covered | - |
| 04.1 sign-in rate limits | 10 starts/5 min; 5 failed callbacks | google.spec "five junk callbacks from anyone do not lock out a real sign-in" | partly | Start-rate limit and per-email limit not e2e |
| 04.1 native app code | One-time code for iOS app | none | not covered | Later phase |
| 04.2 owner 2FA | TOTP, recovery codes, rotation, lockout, key file | twofa.spec (8 tests); twofa-ui.spec (5 tests) | covered | CLI 2FA reset unit only (twofa.test) |
| 04.3 roles and grants | Contributor/viewer, room/agent grants, can-send | none | not covered | NOT BUILT (L2.3) |
| 04.4 request protection | Host/Origin, CSRF, JSON only, no CORS, headers | security.spec (20 tests, e.g. "the shell has a strict CSP, no CORS, and the usual hardening headers"); agents.spec "writes need the anti-forgery token and a matching Origin" | covered | HSTS needs public mode (not built) |
| 04.5 member messages and taint | Stamped sender, sanitized names, taint gates, member budget | none | partly | Taint engine unit-tested (routing.test); member posting, name sanitizing, member budget NOT BUILT |
| 04.6/04.7 prompt rules, neutralizing | Roster block; speaker-line neutralizing | profile.spec "a forged profile set by the owner stays one quoted line per field…" | partly | Roster and neutralizing otherwise unit only |
| 04.8 audit log | Append-only, owner-only, no secrets/text | audit-ui.spec "the audit log shows a restart under Agents with the agent's name"; resources.spec / agent-limits.spec audit checks | partly | Append-only storage rule and "no message text" not e2e |

## Spec 05: requests and approvals ("Needs you")

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 05.1-05.3 requests (ask/check/answer/snooze/dismiss) | Agents ask; owner answers in one inbox | requests.spec (15 tests; also "the answer message is from the owner, tags the request id and option, never carries the agent's title…", "the request live event carries the view and the open count…", "audit rows … none holds the title or body"); needs-ui.spec bell on/off | partly | API, events and audit covered; the Needs you page answering, snoozing and dismissing by clicks not e2e; fyi limits and snooze wake-up not e2e |
| 05.4 approvals for hard stops | Single-use hash-bound grant, 24 h expiry | requests.spec S21 tests (4) | covered | Held tasks clearing on approval is G6 |
| 05.5 delivery/push | Counts, live events, cards as plain text | screens.spec "a forced 500 on a served route still reaches the console" (mocked) | not covered | NOT BUILT; UI error path only, with mocked routes |

## Spec 06: autonomy, budgets, pause, tasks

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 06.1 autonomy level | off/supervised/autonomous, owner only, audited | pause-ui.spec "autonomy from the agent menu: supervised, autonomous set and revert"; agent-limits.spec D42 test | covered | Audit of autonomy change not asserted e2e |
| 06.4 self-edit and runbooks (#576 slice 2) | self_update (instructions, skills), runbook tools, autonomous only, held when tainted or member DM, 10 a day, versions, revert, 9 owner routes | server/test/tools/self-edit.test.ts (tools, cap, hold, approve/reject/stale, revert, routes, re-create resets); agent cli.test, d114-host-mcp.test | covered | e2e: f576-autonomous-ui.spec |
| 06.2 pause (agent + global, D41/D42) | Pause stops turns; Pause all stops every agent | agent-limits.spec (pause tests); pause-ui.spec; limits-ui.spec "Manage, Pause and daily limits: pause shows in the header and holds replies; limits are saved and audited" | covered | "One notice per conversation; rooms on next message" not asserted |
| 06.2 daily budgets | 5M tokens, 1000 actions, UTC day, mid-turn cancel | agent-limits.spec "GET limits shows the defaults, the day's usage and the next 00:00 UTC"; action-limit test | partly | Token-limit stop and day rollover not e2e |
| 06.2 member budget | Separate per-person member budget | none | not covered | NOT BUILT |
| 06.3 task queue | Tasks, pull, finish, held, 3 attempts → blocked | none | not covered | NOT BUILT (no routes) |

## Spec 07: browser, secrets, apps, host sessions, external agents

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| B1 web search/fetch | Web off by default, owner only; taints turn | resources.spec "web access on and memory under 4 GB: the change succeeds with a warning…"; ui-live.spec "the live row shows Running `tool` while a call is held…" | partly | Web-taint refusal unit only (routing.test "a web read mid-turn taints…", model-proxy.test) |
| B2 browser sidecar | Per-agent Chromium sidecar, hardened, egress proxy | browser.spec "hiring with browser:true gets 409 browser_unavailable and no agent is made"; "PATCH browser:true gets 409…"; 4 sidecar tests ("each sidecar: non-root, read-only…", "…only 127.0.0.1:9223 listens…", "…plain Node has no route out…", "the egress proxy: public 80/443 only…") | partly | Feature held (`BROWSER_AVAILABLE=false`); sidecar tests skip without Docker + a sidecar (allowed to skip in CI) |
| B3 live view / take control | Owner watches, takes control; agent input refused | none | partly | Unit only (browser-routes.test, browser-live.test); held |
| B4 browser help | Agent asks for help; fixed line when tainted | none | partly | Unit only (browser-help.test); held |
| V vault (07.2, D37) | Owner secrets, per-agent grants, egress lock after get | vault.spec (11 tests, all `test.fail`), e.g. "after a vault get: Bash, Write and remember are refused", "redaction: the secret never appears in messages, the stream or another agent's prompt" | not covered | NOT BUILT on main (`VAULT_ENABLED=false`, routes 501); tests are expected failures |
| 07.3 apps/connectors | Per-agent apps, QR login in live view | none | not covered | NOT BUILT |
| 07.4 host session agents | Terminal session agent, HOST tag, deny list | none | not covered | NOT BUILT |
| 07.5b connected agents | Third-party agents, consent, tainted, no tools | p229-consent-ui.spec; server connected-agents, d229-security, d229-closing | covered | Text only in v1; map in d229 Built |
| 07.6 code-host credential | Per-agent repo-scoped credential, reach check | code-host.test.ts, git-credential.test.ts, codehost-ui.spec.ts | partly | D66 built; reach check not built |
| 07.8 acceptance | Tainted: no help/secrets; takeover blocks nav; member no view | none | not covered | Depends on V and B3/B4 (not built/held) |

### X: external agents (ARCHITECTURE X, spec 07.5, D43)

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| X add from UI | Owner adds agent; token shown once; EXTERNAL tag | external-ui.spec "add an external agent: token shown once, works as a Bearer header on the listener, EXTERNAL tag, no Restart" | covered | - |
| X owner routes, token once | Owner-only + CSRF; token never shown again | external.spec "owner routes: owner only with CSRF; the token is shown once and never again; kind is external" | covered | Hashed storage not observable black-box |
| X listener | Own port, header token only, uniform 401 | external.spec "the listener: its own port, header token only, same 401 for every bad token, UI routes absent" | covered | - |
| X rotate/revoke/lay off | Old token stops at once; long poll ends | external.spec "rotating, revoking and laying off stop the old token at once, and end an open long poll" | covered | - |
| X reach, deny list, taint | Own conversations only; deny hides rooms; replies tainted | external.spec "reach: only its own conversations, a denied agent hides a room, replies are tainted and spoofed fields refused"; "the deny list is readable by the owner only, and never reaches the agent or other views"; external-ui.spec (deny dialog) | covered | - |
| X pause / limits | Pause, Pause all, budgets, rate limits apply | external.spec "pause, Pause all and limits apply: inbox says why, reply and send get 423" | partly | Title says limits, but only pause and Pause all are asserted; daily limits and rate limits not exercised |
| X vault | Sign-in entry grantable to an external agent; code-host token grant refused; vault_get over /x/v1/vault in relaxed mode only, 423 when stopped, refused while tainted outside a relaxed chat | vault.spec "external agents: a sign-in entry can be granted to one (#2036 gap 2), a code-host token is refused (grant_not_container)"; d2036-external-parity.test "2. the vault" | partly | /x/v1/vault itself is unit only (d2036 test 2), no e2e [automapal-orcie-be-4] |
| X bind rules | Start-up refuses 0.0.0.0 and public addresses | none | not covered | Unit only (external-agents.test "start-up refuses a public or wildcard address and the UI's port", "locks an address out after 10 bad tokens"); e2e uses 127.0.0.1:7791 |
| X member-message refusal, audit | Refused while unhandled member message; audited | none | not covered | Members not built; audit rows not asserted |

## Spec 08: clients (web)

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 08.1 layout, URLs, title | Slack-like sidebar, deep links, unread in title | smoke.spec (4 tests); ui-live.spec unread test | covered | Back/Forward history not asserted |
| 08.1 live updates | Push stream with periodic session recheck | smoke.spec "a revoked session signs the page out and stops it sending"; live.spec resume test | covered | - |
| 08.1.1 grouping, dividers, scrolling | 5-min grouping, day dividers, New line, Jump to latest | ui-live.spec unread test (New divider) | partly | Grouping, day dividers, Jump to latest, history paging unit only (timeline.test) |
| 08.1.1 row actions | Reply in thread, Copy text, Copy link | threads.spec (open-thread) | partly | Copy text / Copy link not e2e |
| 08.1.1 composer | Enter rules, drafts, @ mentions, outbox retry | smoke.spec send; threads.spec thread composer | partly | Mentions, per-conversation drafts, failed-send Retry/Delete unit only |
| 08.1.2 test ids | Stable data-testid contract | testids.spec "every test id the e2e suite uses is listed in spec 08 §1.2" | covered | - |
| 08.1 panels | Wizard, Manage, People, Needs you, tasks, vault | profile-ui, agent-menu, resources-ui, limits-ui, needs-ui specs | partly | People panel actions, tasks view, vault manager, Needs you answers not e2e |
| 08.2 mobile app | Native iOS | none | not covered | Later phase |
| 08.3 accessibility/quality | Keyboard, labels, no sideways scroll, phone width | screens.spec "screen <path> at <width> px" (16 tests: 8 screens × 1280/390) | partly | Known failures (KNOWN list): tap targets <44 px on every phone screen (/, /settings, /people, /audit, /reminders, /needs, /c/dm-echo), and /org@390 tap + clip (long name pushes the card's ⋯ menu off the chart). All 1280 px screens expected clean. Keyboard-only flows not tested |

## Spec 09: operations and deployment

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| 09.1 install/setup/commands | Idempotent setup, up/down/status/signin, provider commands | restart.spec "agents, rooms, history, the event log and sign-ins survive down and up…" | partly | Fake mode, no Docker/images; status, logs, restart, autostart, provider add/remove not e2e |
| 09.2 listeners and exposure | Loopback only; external listener private only | security.spec "the server answers on loopback only" (skips without non-loopback NIC); external.spec listener test; peers.spec "the peer listener binds loopback or private addresses only…" | partly | Peer listener bind rules now e2e (peers.spec) |
| 09.3 public mode | Tunnel host rules, `__Host-` cookies, HSTS, start-up refusals | security.spec scenario 18 status test | not covered | NOT BUILT (only cookie-name helper exists) |
| 09.4 resilience | Watchdog, never kill by name, retry open turns | decoy.spec "stopAll leaves an unlabeled orcie- container running and stops only ours" | partly | Watchdog and turn retry NOT BUILT; decoy skips without Docker |
| 09.5 data/backups | One DB, modes 700, archive on lay-off | restart.spec (data survives) | partly | Backup/restore and permissions not e2e |
| 09.5b static serving, CSP, status | Shell fallback, no traversal, static CSP, status route | security.spec "unregistered routes never answer 200 or HTML…", "an unknown path under the API prefix never returns the web shell", "the shell has a strict CSP…", status tests; smoke.spec CSP watch | covered | - |
| 09.6/09.7 logs, release, CI | Audit/logs; release CI (D50 local `npm run ci`) | none | not covered | Process; e2e runs only with `ORCIE_CI_E2E=1` |

## ARCHITECTURE build plan and design docs

| Item | What the design says (≤12 words) | e2e test(s) | Status | Gap |
|---|---|---|---|---|
| M0 | Skeleton, default-deny registry, test hooks | security.spec default-deny tests; agents.spec "signed out, every agent and room route is refused and creates nothing" | covered | - |
| L1.1 | Land branches; e2e smoke | smoke.spec | covered | Process item |
| L1.2 | Store, rooms, SSE, router, scheduler, local sign-in | l1.spec; live.spec; restart.spec; security.spec | covered | - |
| L1.3 | Container image, Docker runtime, Claude adapter, MCP tools | containers.spec; decoy.spec | partly | Skip without Docker; e2e uses fake provider/runtime; real Claude only manual smoke |
| L1.4 | Journal, notes, memory block | l1.spec; restart.spec memory test | covered | - |
| L1.5 | `orcie` setup/up/down/status/signin | restart.spec operator-commands test | partly | `--fake`; status and real provider sign-in not e2e |
| L1.6 | Web sidebar, DMs, rooms, composer, create agent/room | smoke.spec; ui-live.spec; profile-ui.spec | partly | Create room and add agents via UI not e2e (web test only) |
| L1.7 | E2E against real stack + security smoke | whole suite | covered | - |
| L1.8 | HR hires on owner's untainted message | scenario31.spec (6 tests) | covered | - |
| L1.9 | Per-agent CPU/memory/disk presets, persisted | agents.spec "D33 resources and role…"; resources.spec; containers.spec limits | partly | Disk quota NOT BUILT; container limits check skip-able |
| L1.10 / web-ui F1-F4 | Working within 1 s, Stop, unread agree, no scroll | ui-live.spec (7 tests incl. "desktop/phone …px: a held turn shows Working…, the live row and Stop within a second…"); screens.spec | partly | "A member never receives activity/typing" untestable (members) |
| M7a/M7b/M7c | Web shell; sign-in/2FA screens; remaining panels | smoke, twofa-ui, profile-ui, agent-menu, limits-ui, resources-ui | partly | Needs you, tasks, browser view panels not built |
| L2.1 | Owner 2FA, lockouts, gate, CLI reset | twofa.spec; twofa-ui.spec | covered | CLI reset unit only |
| L2.2 | Google sign-in via cloud, people, sessions, disable cut | google.spec; people.spec | covered | - |
| L2.3 | Roles, grants, can-send, member senderRole/taint | none | not covered | NOT BUILT |
| L2.4 | Member messages, taint, rate limits, member budget | none | partly | Taint engine unit only; member side NOT BUILT |
| L2.5 | Public mode via Orcie Cloud C1 tunnel | none | not covered | NOT BUILT |
| L2.6 / LC | Lay-off (typed, archive, retired history), restart, recreate, fleet | agent-menu.spec (2 tests); audit-ui.spec | partly | Retired history, archive list, recreate, fleet commands not e2e |
| L2.7 | Audit viewer and People UI | audit-ui.spec; activity-ui.spec; screens.spec "/people" | partly | People UI actions (approve, disable, revoke) not driven in the browser |
| X | External agents | see X table | partly | 5 of 9 sub-items covered; limits, vault refusal, bind rules, audit missing |
| C0 | Instance registration; Google via cloud assertion | google.spec (fake issuer) | partly | Real cloud registration not e2e |
| C1 | Namespaces and tunnel | none | not covered | NOT BUILT |
| C2 | Direct peer pairing, mTLS, fingerprint, unpair | peers.spec (7 tests, two real instances): "a pairing code is shown once…", "a wrong fingerprint on confirm is refused and nothing activates…", "accept on B with A's code, confirm the same fingerprint on both sides…", "unpair: DELETE /api/peers/:id needs CSRF…", "the code expires after 10 minutes…", "the peer listener binds loopback or private addresses only…" | covered | A connection dropped for clock skew is reported as "used or cancelled" (peer_closed answer pending, commander) |
| C3/C4 (L3) | Shared agents; network rooms | none | not covered | NOT BUILT |
| P0 | Provider fixed at hire; models grouped; resets | providers.spec (7 tests); resources-ui.spec "Manage, Resources and model…" | covered | 2 tests skip when every provider is signed in |
| P1 | OpenAI via Codex, ChatGPT sign-in only (D49) | provider-signin-ui.spec "sign in with ChatGPT from Settings: masked code, OpenAI's link…"; "after a reload, Start over replaces the waiting sign-in…" | partly | Sign-in covered; Codex runner/hook equivalence unit/offline only (codex-mock), no Codex agent turn e2e |
| P2 | Grok via Codex runner with xAI key | none | not covered | NOT BUILT |
| V (D36/D37) | Vault | vault.spec (all `test.fail`) | not covered | NOT BUILT on main |
| R (D36) | Resources and disk quota | resources.spec; resources-ui.spec | partly | Disk quota and usage warnings NOT BUILT |
| B1-B4 | Web access, browser sidecar, live view, help | see spec 07 rows | partly | B2-B4 held |
| U1 Sidebar | Sections with +, Ctrl+K, org chart, footer tools, theme | ui-live.spec (sidebar footer "1 working"); org.spec (open-org) | partly | +, collapse, Ctrl+K, theme web-test only (shell-f1.test) |
| U2 Rooms and members | Create room, Agents (N) checklist, reply mode, rename/archive | none | partly | Web/unit only (u2.test, app.test "creates a room…", routing.test sequential); design conflicts with spec 01.4 "Rooms are always parallel (no sequential mode)" |
| U3 Org chart | Tree from You, managers, click opens DM | org.spec "org chart lists every agent under You and opens the DM on click" | covered | Loop handling unit only |
| U4 Agent menu | Profile, Resources, Restart, Lay off (owner) | agent-menu.spec (2 tests); profile-ui.spec "from a room's member list…"; resources-ui.spec | covered | - |
| U5 Composer and threads | Bold/code, @mentions, attach, counter; thread panel | threads.spec (3 tests) | partly | Formatting, mentions, counter web-test only; attach not built |
| U6 Needs you | Requests inbox with answer buttons, badge | needs-ui.spec (bell and page against the real server); screens.spec /needs at 1280/390 | partly | Answer/snooze/dismiss buttons not driven in e2e (API is, in requests.spec); a filled request card not screen-checked |
| U7 Reminders and promises | Per agent list; cancel; overdue | reminders-ui.spec "reminders and promises show per agent; overdue is marked; a reminder can be cancelled" | covered | "In Needs you when due" not built |
| U8 Autonomy and Pause all | Autonomy switch, Pause all, paused banner | pause-ui.spec (2 tests) | covered | - |
| U9 Search | Rooms, agents, people, messages; keyboard first | none | not covered | Server search NOT BUILT; quick-switch is web-test only |
| U10 Files | Upload, attachments, download | none | not covered | NOT BUILT (`features.files: false`); u10.test web only |
| U11 Activity and audit | Activity feed and audit log view | activity-ui.spec "tool calls show on the audit page's Tool calls tab"; audit-ui.spec | covered | - |
| U12 Onboarding | First-run: hire via HR, create a room | get-started.spec "home shows Get started with steps checked off from live state" | partly | Checks the checklist reflects state; does not walk the first-run path on a fresh install |
| Install (brew) | Release tarball, tap, upgrade keeps data | none | not covered | Unit only (ops.test release package); tap private |

## Summary

Counts (all table rows, 173 total; the X and B1-B4 summary rows in the build-plan table repeat their detail rows): **covered 53**, **partly 80**, **not covered 40** (was 48, 79, 46 before G1 and C2).
- Spec 10 (43 scenarios + 1 testability row = 44): covered 11, partly 21, not covered 12.
- Not-covered rows are mostly NOT BUILT: vault, search, files, tasks, member grants, public mode, restart retry, connectors/host sessions/apps/code-host, C1/C3/C4, P2.

Notes on specific suites:
- **external.spec / external-ui.spec (X):** 8 tests; the owner-facing flow, listener, token lifecycle, reach, deny list and taint are covered. Gaps: "pause, Pause all and limits apply…" asserts only pauses; "no vault…" is `test.fail`; start-up bind refusal, rate limits, audit and the member-message refusal have no e2e.
- **screens.spec:** 16 screen tests + 1 console test. KNOWN expected failures: `tap` on all 7 other phone screens, `tap`+`clip` on `/org@390`. The test fails when a known failure is fixed, so the list must be trimmed in the fixing change.
- **Skips / expected fails:** containers, browser sidecar, decoy, security exposure skip without Docker/NIC; vault.spec 11/11 and external.spec 1 are `test.fail`; providers.spec 2 tests skip when all providers are signed in. Under D50 strict CI, decoy and security-exposure are not on the allow-skip list (`containers,browser`), so they fail on a runner without Docker or a non-loopback NIC.
- smoke.spec's header comment says UI tests need `ORCIE_E2E_UI=1`; no such gate exists in the code (stale comment).

### Top 10 gaps by user impact

1. **Needs you / approvals (spec 05, U6, S20-S22):** built (G1, #49) and covered by requests.spec at the API level. Left: the page's buttons in e2e, and held tasks clearing on approval (G6).
2. **Members (L2.3/L2.4; S7, S9, S11, S13-S15, S19, S34-S36):** grants, member posting, rate limits and member budget not built. The taint engine is only unit-tested; no e2e proves the prompt-injection boundary end to end.
3. **Vault (V, D37; S13 part, X no-vault):** not built on main. All 11 vault.spec tests are expected failures, so the D37 egress rules are not exercised.
4. **Restart mid-turn retry (S5, S38, 02.7, 09.4):** no retry logic and no kill-during-turn e2e. A turn interrupted by a restart is not retried at most twice as specified.
5. **Search (U9, 01.8, 03.6):** `/api/search` 501, no FTS index; only client-side sidebar filtering exists.
6. **Files and attachments (U10, 03.5):** `/api/files` 501, `features.files:false`; no upload/download or forced-download safety tested.
7. **Container isolation in CI (L1.3, D34, 02.2):** the suite runs the fake runtime; containers.spec and decoy.spec skip without Docker, so hardening (non-root, read-only, caps, limits, labels) is not guaranteed to run.
8. **Browser B2-B4 (07.1, 07.8):** held (`BROWSER_AVAILABLE=false`). Sidecar e2e can skip; live view, take control and help requests are unit-only.
9. **Tasks (06.3, S25, S26):** no task routes. Held tasks for member-influenced work and the autonomy-off refusal don't exist.
10. **Public mode (L2.5/C1, 09.3, S18):** not built. Only the local status route's handling of proxy headers is tested; Host/Origin rules, `__Host-` cookies and HSTS on a public name are untested.

Also worth noting: room management (U2: create, members, rename/archive) and the ack-drop rules (S37) are built but only unit-tested. U2's sequential reply mode conflicts with spec 01.4 ("Rooms are always parallel").
