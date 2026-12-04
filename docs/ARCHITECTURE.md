# Architecture and build plan (v0.4)

Written from `docs/spec` v1.1.9 (spec SHA-256 recorded in PROVENANCE) only. Section references like "04.5" point into the spec. Reviewed by automapal-lead
(adopted as the build plan, with the decisions in section 9) and by qa-security.

## 1. Stack choices

| Concern | Choice | Why |
|---|---|---|
| Central model | Protocol Buffers (`proto/`), linted and breaking-change checked with `buf`; TypeScript (protobuf-es, no `eval`) and Python generated from it (section 10) | one model for every language and platform; other languages can be added later without rewriting the contract |
| Language | TypeScript for the server, CLI, agent service and web in v1; Python gets the generated model and the conformance suite | one implementation language for v1, the model stays language-neutral |
| Server runtime | Node.js current LTS | mature, good subprocess and stream support |
| HTTP | a small framework with explicit route registration (e.g. Fastify) | the route table is the authorization table (default deny) |
| Store | SQLite, WAL mode, FTS5 for search | one local file (09.5); transactions give atomic grant redemption and task pull |
| Live updates | Server-Sent Events, one stream per viewer, filtered server-side | simple, proxy-friendly; the browser-view relay uses its own websocket |
| Containers | Docker-compatible CLI behind a `ContainerRuntime` interface | macOS and Linux hosts (00.7); runtime choice stays swappable |
| AI tool | `AiProvider` port, one adapter per provider (section 13); v1 adapter drives the Claude CLI headless | spec 00.7; a scripted fake adapter makes every test deterministic |
| Connected agents | `AgentConnector` port, one adapter per third-party service (section 13) | spec 07.5b |
| Agent tools | an MCP server inside each container that calls the Agent API with the agent's token | standard tool protocol the AI CLI already speaks |
| Web | React + Vite single-page app, strict CSP, sanitized markdown only | 08.1 |
| Tests | Vitest (unit/integration), black-box acceptance suite over HTTP against a real server with the fake adapter | 10, README "tests first" |

## 2. Processes and listeners (09.2)

```
 owner browser / CLI / tunnel
          |
   [UI+API listener, loopback] ----+
                                   |       core server (one process)
   [Agent API, loopback/host alias]+--  router · turn scheduler · taint · memory
                                   |       requests · tasks · budgets · audit
   [Private API, private net]  ----+       SQLite (WAL, FTS5) + files on disk
                                   |
           +-----------------------+------------------+
           |                       |                  |
   container agent           host-session agent   external agent
   (agent service +          (tmux bridge,        (polls private API
    AI CLI + MCP tools        host tool wrappers)  with own token)
    + optional browser)
```

- Watchdog: a separate small process (09.4) installed outside the checkout.
- CLI: talks to the UI+API listener with the local service token over loopback only (04.4).

## 3. Server modules

Each module owns its tables; other modules call it through a typed interface, never its tables.

1. **store**: schema, migrations, transactions, FTS index. Audit table protected by triggers that block update and delete (04.8).
2. **identity**: Google OIDC with PKCE, owner binding, people states, sessions (hashed tokens, 10 per person), TOTP 2FA with durable
   lockouts, recovery codes, local owner link. Native one-time codes are not built in v1 (D6); they arrive with the later iOS app.
3. **policy**: one table mapping every route and every agent tool to who may call it (owner+2FA, member with grant, agent, service
   token) and whether taint blocks it. Anything not in the table is owner-only. Request guards: Host/Origin, anti-forgery token,
   JSON-only, security headers, public-mode checks (04.4, 09.3).
4. **conversations**: owner DMs, rooms (stable id, rename, archive, delete), agent-to-agent DMs, messages, numbering, threads,
   attachments, unread per viewer, search with visibility filter.
5. **router**: addressing (asked vs mentioned, "ask only with @"), who is woken, NO_REPLY and acknowledgement dropping, loop guard
   computed from history, reply-to-thread routing (01.4–01.6).
6. **scheduler**: one serial queue per (conversation, agent); delivery positions advance only after a successful turn; retry at most
   twice after restart; draft revision second pass; stop/cancel; pause and budget checks before start and on each action (06.2).
7. **taint**: decides turn taint from what was delivered; tracks per (agent, conversation) taint until a newer owner message is
   handled; starts a fresh session when taint ends (04.5). Exposes one `isTainted(turn)` used by policy.
8. **prompt**: builds the turn prompt: wake reason, memory block, roster, neutralized messages (01.3, 04.6, 04.7). Pure functions,
   heavily unit-tested.
9. **memory**: journal derived from history (rebuilt at start, skips tainted), notes, promises, reminders (UTC), relevance and
   "meanwhile" selection; no owner-private block in conversations others can read (03.2).
10. **agents**: kinds, hiring (wizard backend, caps, HR rules), profiles, resources, tokens (random, revocable), lay-off with archive,
    startup reconciliation, health.
11. **runtime**: `ContainerRuntime` (create, recreate, limits, disk quota enforced on Linux and on macOS a documented limit with usage monitoring, a warning and a hard stop (02.4), logs, exec), host-session bridge, external-agent inbox.
12. **requests**: requests, answers, snooze, expiry (also checked on read), grants with byte-exact hash and atomic redemption (05).
13. **autonomy**: levels, pause (agent and global), daily budgets, member budgets, task queue with held tasks (06).
14. **vault** and **files**: encrypted secrets with per-agent grants; uploads with forced-download serving (03.5, 07.2).
15. **browser**: per-agent browser control proxy, takeover lock, activity detection, live-view relay (07.1).
16. **events**: per-viewer SSE fan-out with visibility filter and periodic session recheck (08.1).
17. **audit**: one `audit.record()` used by every module; actor from session; "on whose request" for agent-caused rows.

## 4. Container agent

- Image: non-root user, agent service, AI CLI, MCP tool server, optional browser. Storage volume per agent (workspace, browser
  profile, sessions). Published port: agent service only, on loopback, random.
- The agent service accepts a turn (prompt, session id, model), runs the adapter, streams tool events and the final reply back.
  Every endpoint except health needs the agent token.
- The MCP tools (remember, recall, read room, promise, remind, send, DM and wait, ask, files, tasks, vault use, browser help) are thin
  calls to the Agent API. The server makes every decision about taint, policy and budget. The container is never trusted.

## 5. Key invariants and where they are enforced

| Invariant | Enforced in |
|---|---|
| Sender comes from session or token, never body | identity + policy; bodies with sender/taint/role fields rejected (400) |
| Default deny | policy table; a CI test fails if any route lacks an entry |
| Taint is server-decided | taint module only; agents cannot pass taint flags |
| Derived data never drifts | journal, counters and loop guard rebuilt from messages |
| Single use approvals | one SQL transaction: check and mark used |
| Audit is append-only | database triggers plus no update/delete code path |

## 6. Build plan

Milestones follow the spec's build order. Each milestone starts with its acceptance scenarios (spec 10) as failing black-box
tests written by qa-security; developers write the unit and integration tests.
qa-security reviews every PR for spec conformance and leakage; nothing merges without passing CI and a signed-off commit.

| M | Scope (spec) | Scenarios | Lead |
|---|---|---|---|
| M0 | Repo skeleton, **proto toolchain (buf, TypeScript and Python codegen, conformance suite; D18)**, CI, DCO check, the four spec 10 Testability hooks (D2), branch protection, lint, test harness, fake AI adapter, shared API types, PROVENANCE template, **default-deny route registry** (every route registered with who may call it; unregistered routes answer owner-only; M3 adds real session and 2FA checks) | – | backend |
| M1 | store, conversations, messages, SSE, search (01, 03.6) | 3, 39 | backend |
| M2 | agent service, container runtime, Claude adapter, scheduler with one turn per message, stop, retry, **per-turn record of handled messages and the tool refusal gate** used later by taint (02, 01.3, 01.9) | 4, 5, 38 | backend |
| M3 | identity, 2FA (no native one-time-code sign-in in v1), policy, request guards (with a Host/Origin guard test), audit, member and viewer visibility, disable cut-off (04.1–04.4, 04.8) | 10, 11, 12, 16, 17 | backend + qa |
| M4 | rooms, addressing, loop guard, threads, acknowledgements, draft revision (01) | 1, 2, 37 | backend |
| M5 | memory, prompt building, taint, members, rate limits, neutralizing (03, 04.5–04.7) | 6–9, 13–15, 19, 34–36 | backend + qa |
| M6 | HR and wizard backend, lifecycle, resources, lay-off, requests and approvals (02, 05) | 20–22, 27–29, 31 | backend |
| M7 | web client: layout, URLs, messages, threads, wizard, manage, people, Needs you (08) | 32, 33 | frontend |
| M8 | browser, vault, files, operations (install, CLI, watchdog, public mode) (07, 09) | 18, 30 (status route returns release version and commit id only) | backend + frontend |
| M9 | autonomy, budgets, tasks, host sessions, external agents (06, 07.4–07.5) | 23–26 | backend |

The web client (M7) is split so the frontend is not blocked behind M3:
- **M7a** shell and conversations (sidebar, deep links, message list, composer, SSE with resume): starts once the M1 routes and contract drafts exist, against mocks until then.
- **M7b** sign-in and 2FA screens: with M3.
- **M7c** remaining panels (hiring wizard, Manage, People and access, Needs you, tasks, browser view): with M6, M8 and M9.

### L1: local container version (first, D27)

Goal: on a fresh checkout, `npm run setup` then `npm run up` gives a working platform on `http://127.0.0.1:8088` (port configurable): the owner chats with real Claude agents running in containers, in DMs and rooms.

| Part | Scope | Owner |
|---|---|---|
| L1.1 | Land the open branches on `main`: proto toolchain, thin local server, web contract, e2e smoke | each branch's author |
| L1.2 | Server: SQLite store, conversations, rooms, messages, SSE, router with @-addressing, scheduler (one serial queue per agent and conversation), session table keyed (workspace, agent, conversation), a local owner sign-in on loopback only (no Google, no 2FA yet) | backend-dev |
| L1.3 | Container agent: image with the Claude CLI, the agent service and the MCP tools (remember, recall, read room, send, DM and wait); `ContainerRuntime` over the Docker CLI; Claude `AiProvider` with the owner's subscription token mounted per agent | backend-dev |
| L1.4 | Memory: journal, notes and the memory block (03.1, 03.2) | backend-dev |
| L1.5 | **`orcie` command** (D33): after cloning, `./orcie setup` checks prerequisites (Docker, Node), installs dependencies, asks the owner to sign in to an AI provider (Claude first) into the CredentialStore, builds the image and web app, creates the HR agent, then starts the stack and prints the URL and a sign-in link. `orcie up` / `down` / `status` / `signin` follow. | backend-dev |
| L1.8 | **HR agent hires** (02.3, D33): HR's only tools are `hire_agent` and `create_room`; a hire needs the owner's own untainted message in the turn (scenario 31); each hire creates a container agent with the requested role, instructions and resource preset | backend-dev, qa-security |
| L1.9 | **Per-agent resources** (02.4, D33): every container gets its own CPU and memory limit and a disk quota (Linux) from a preset; values persist and are re-applied on recreate; the agent view shows them | backend-dev, frontend-dev |
| L1.6 | Web: sidebar, DMs, rooms, composer, live stream, create agent (simple form, wizard later), create room and add agents | frontend-dev |
| L1.7 | E2E: Playwright against a real stack on a spare port with the fake adapter in CI, plus a manual smoke with real Claude; security smoke for loopback-only binding, default deny and token checks | qa-security |

Done when: two agents in a room answer an @-mention, each keeps a separate session for the room and for its DM, a fact told in a DM is recalled in the room through memory, and all of it survives `down` / `up`.

### Milestone L2: members and roles (after L1 and B1)

Spec 04, 08 and 09.3. Each step starts with its spec 10 scenarios as failing tests (qa-security).

| Step | Scope | Scenarios | Lead |
|---|---|---|---|
| L2.1 | Owner 2FA (04.2): TOTP enrolment, recovery codes, durable lockouts, "2FA required" gate on every route but profile/2FA/sign-out, session rotation; 2FA reset from the command line | 16, 17 | backend, frontend (screens) |
| L2.2 | People: Google sign-in (04.1) through the Automapal cloud as issuer (D40; no owner-supplied OAuth client), pending/approved/disabled, owner approval, sessions list with revoke, disable cuts live streams within 5 s | 12 | backend, frontend (People panel) |
| L2.3 | Roles and grants (04.3): contributor and viewer, per-room and per-agent grants, can-send switch; ungranted and unknown look the same (404); member sessions plug into the stream's `canSend` | 11, 36 | backend, qa |
| L2.4 | Member messages and taint (04.5-04.7): stamped sender, sanitised display names, roster block, durable rate limits, per-person member budget, taint session rules; one shared refusal on owner-only agent routes | 9, 10, 13-15, 19, 34, 35 | backend, qa |
| L2.5 | Public mode (09.3) through Orcie Cloud C1 (`docs/design/cloud-connect.md`, D35): outbound tunnel to `{namespace}.orcie.automapal.com`, one origin per instance, the start-up refusals, Host/Origin rules, `__Host-` and `Secure` cookies, HSTS; manual go-live gate; the `__Host-` cookie test from L2.2 moves onto a real public-mode server | 18 | backend, commander (tunnel on the Mac) |
| L2.6 | Folded into LC (D36). Lay-off (02.4): typed confirmation, archive first, retire with history kept; authors by agent id, "(retired)" and "new" marks when a name is reused | 28 | backend, frontend |
| L2.7 | Audit viewer and the People and access UI (08.1) | - | frontend |
| X | External agents (07.5), owner priority before the cloud: an agent with no container, driven by a remote client (for example a Claude Code session on another machine) that polls its inbox and posts replies, `read_room` and `send_message` over HTTPS with its own token. Separate listener bound only to loopback or a private-network address (start-up refuses `0.0.0.0` and public addresses); one token per agent, shown once, stored hashed, revocable; fixed identity, deny list, rate limits, budgets and pause apply; audited; never given the code-host credential or the vault; refused while a conversation holds an unhandled member message (04.7). Adapted from the old host tools under D38. Reachable across machines on a LAN or private overlay network until C1 exists. | - | commander (server), frontend (Manage UI, EXTERNAL tag), QA tests first |
| C2 | Direct peer pairing (D44, `docs/design/cloud-connect.md` C2), next after X: pairing code and QR, fingerprint confirm, peer listener with X's bind rules, mutual TLS 1.3 with pinned Ed25519 keys, sequence and timestamp checks, unpair takes effect at once, Settings switch for direct. The commander builds it now while backend finishes V, then the files, requests and search servers (owner priority). QA's failing tests first; the commander runs it Mac to Mac over Tailscale | - | qa (tests first), commander (protocol, listener, two-machine run), backend (review), frontend (pairing screens) |
| P | Choice of AI provider at setup (owner request, 2026-12-04; D21 adapters). P0 (owner rule, first, does not wait for P1/P2): hiring picks a provider, then one of its models; after hiring the provider is fixed and the model can change only within that provider; switching provider means hiring a new agent. `GET /api/models` is grouped by provider; `PUT /resources` with another provider's model gets 400 `model_not_for_provider`; no route, HR's `hire_agent` tool included, can set or change `providerId` outside the hire, and the hire itself refuses a model that isn't the chosen provider's. Codes: 400 `model_not_for_provider`, 400 `provider_fixed` for any body that sets or changes `providerId` after the hire (never silently ignored), 400 `provider_not_signed_in` for a hire with a provider that isn't signed in; HR's `hire_agent` gets the same refusals as tool errors. Existing agents: a model the owner chose and the provider accepted stays valid; the agent is moved to its provider's default model (one `agent.model_reset` audit row and a note in its DM) only (a) at start-up when its stored model is in another provider's built-in list, or (b) when a turn fails because the provider reports the model doesn't exist; no reset ever follows from a fetched list or a failed fetch (amended 2026-12-04, QA); an agent whose provider is signed out keeps its record but its turns are refused with status `provider_signed_out` until the owner signs in again. P1 OpenAI: a second agent image with the Codex CLI run headless (`codex exec --json`), the same MCP tools, default-deny tool list, sign-in with the user's ChatGPT login or API key in the CredentialStore. P2 Grok: the same Codex runner with xAI as a custom OpenAI-compatible provider (user's own xAI key), no third image. `orcie setup` asks which providers to sign in to (at least one); hire form and HR offer only signed-in providers; each agent shows its provider. Gates: each agent's container gets only its own provider's token; QA's hook-equivalence test is written first and is P1's entry test: (a) tools and shell commands are refused unless listed; (b) D30 gated tools are refused in a tainted turn; (c) the Codex config and approval mode are fixed outside the agent's reach, never full-auto or danger; (d) the provider token never appears in a tool's environment or readable output; (e) the existing PreToolUse hook cases pass unchanged on the Codex runner. P1 does not ship until it passes; P1 image requirements from the commander's Codex 0.174 spike (2026-12-04): the PreToolUse hook is installed pre-trusted in a config the agent cannot write (never `--dangerously-bypass-hook-trust`), with a Codex hook `timeout` well above the hook's own 10 s limit because Codex fails open on a hook timeout; hosted `web_search` disabled; every built-in feature except shell exec disabled; telemetry off (`analytics.enabled=false`); the equivalence test runs offline in CI against a mock Responses API, with no account and no spend; if Codex cannot enforce a refusal in-process, the tool is not offered to it. The providers'-terms check before going public covers OpenAI and xAI. After B3 | - | qa (equivalence test first), commander (adapters, images), frontend (setup and hire provider choice), backend (review) |

## 7. Rules that hold from M0

- Until M3 lands, the server refuses any non-loopback bind and refuses public mode.
- The agent service checks the agent token on every route except health, in constant time.
- Stream resume (`Last-Event-ID`) re-checks the session and current grants and replays only what the viewer may see now.
- The session ("who am I") route works before the second factor and gives the same 401 for revoked, expired or unknown sessions.
- Stored message text is raw and never rewritten; clients render it as text or sanitized markdown.
- The anti-forgery token never appears in a URL.
- Static serving: only files under the configured build folder, no path traversal, no directory listings, the same security
  headers as the API. The `index.html` fallback never answers API paths and returns the same shell for any conversation id.
- The web client runs under a static CSP with no nonces: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self';
  connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`. No inline script or style,
  no eval or `new Function`, no runtime-injected styles; any `blob:` or `data:` use needs qa-security review first.
- The scenario 30 status route returns only `{version, build}` (D15). It answers without sign-in only to a local request (loopback socket,
  local Host, no proxy headers: the same test as the service token, 04.4); anything else, including tunnel traffic, needs an owner
  session. The health endpoint carries no data.
- Tests that need time or restarts (scenarios 2, 5, 19, 38) use an injectable clock and a harness that kills and restarts a test
  server by its own PID file (09.4), built in M0.

## 8. Open items

- **L2 (members):** owner-only agent routes (stop, profile edit, create) give one shared refusal to a member, a request without a CSRF token and an unknown agent; today an unknown agent gets 404 and a missing CSRF token 403.
- **Before the repository goes public:** the `reference/legacy` branch (old Orcie code kept for reference under D38) is deleted, and the public repository is created from `main` only, so no reference-only code is published. The cask switches to a release tarball with its `sha256`.
- **Public mode (M8):** session cookies get `Secure` and the `__Host-` prefix before the server may run in public mode (QA's D29 review).
- **Python's role** beyond the generated model and conformance suite (agent runtime, tooling, a second server?) is the owner's call;
  it decides which boundaries get a proto service definition.
- **Multi-language** is read as programming languages; UI translation is supported by the client message catalogues (section 10) either way.
- **Subscription terms (blocks public launch):** some providers' terms limit using a consumer subscription login inside another product. Before the repository goes public, the owner confirms the terms of each shipped provider adapter allow this setup, or asks the provider; the setup text tells users they use their own subscription under their provider's terms.
- **Connected-agent services:** which services get connectors first, and how each is reached (public API or its own CLI; browser-session connectors are out of v1), is open; each connector needs its own terms and data review.
- **Agent logins** hold admin on the repo until automapal-dev is downgraded to write access (owner's action).
- **Before launch (hard gate):** recreate the repository from a squashed history before it goes public. qa-security checks the new
  repository: no old refs, PRs or tags; every commit has only the company identity as author, committer and sign-off; no personal
  address anywhere in history; the spec content hash still matches.
  Committer rule: on normal merges the gate accepts committer "GitHub <noreply@github.com>" only when the author and
  `Signed-off-by` are the company identity; the pre-launch recreation is rebuilt locally so the company identity is the committer
  on every commit. Merges to main are squash-only, with a signed-off message under the company identity.

## 9. Decisions

| # | Decision | By |
|---|---|---|
| D1 | This document is the build plan, against spec v1.1.7 (spec SHA-256 recorded in PROVENANCE). | automapal-lead |
| D2 | M0 includes the default-deny route registry, the shared TypeScript contract package, and all four Testability hooks from spec 10 as part of M0's definition of done: an injectable clock, a test server restartable on the same data folder (with an abrupt-kill option) through its own PID file, a fake AI adapter that can block mid-turn, and a test-only fake sign-in. The test server serves `apps/web/dist` (path from config) and returns `index.html` for any unknown non-API path; unknown API paths stay default-deny. | automapal-lead |
| D3 | M2 includes the per-turn handled-messages record and the tool refusal gate. backend-dev builds the agent runtime (container service, AI adapter, MCP tools); it calls the server's taint hooks and holds no taint logic. | automapal-lead |
| D4 | Scenario 10 (body sets sender, taint or role) is in M3 with the request guards. | automapal-lead |
| D5 | qa-security writes the black-box acceptance test for each spec 10 scenario at the start of its milestone; developers write unit and integration tests. | automapal-lead |
| D6 | The native iOS app is out of v1; M3 leaves out native one-time-code sign-in. | automapal-lead |
| D7 | Test login is local-only and refused in public mode; it mounts only with an explicit test flag, and the server refuses to start in public mode while that flag is on (09.3). | settled in review |
| D8 | Push uses SSE; a websocket is used only for the live-browser relay. | settled in review |
| D9 | Scenarios 11 and 12 are in M3; member sending and taint stay in M5. | automapal-lead |
| D10 | The web client is split into M7a, M7b and M7c (section 6). | automapal-lead, requested by frontend-dev |
| D11 | qa-security's acceptance-test PRs are reviewed by a developer, never by qa-security itself. | qa-security |
| D12 | CI checks model-dependent scenarios (1, 6, 27) with the scripted fake adapter by asserting on prompts and routing; a documented manual smoke test with the real model runs before each release (spec 10). | spec v1.1.4 |
| D13 | Every number from the spec goes through one config module with the spec value as default (spec 00.4.9). | backend-dev |
| D14 | Settled by spec v1.1.4: a real-model smoke test before each release; disk quota enforced on Linux, macOS uses a documented limit with usage monitoring and a hard stop (M6); a resumed agent stays quiet in a room until the next post there (M9); the lockout message is fixed, with no countdown (M7b); the CSP is static and `'self'`-only, without nonces. | automapal-lead |
| D15 | **Status route:** answers without sign-in only when the request comes from a loopback socket, with a local Host header and no proxy or forwarded headers (the 04.4 service-token test); tunnel traffic and everything else falls to default-deny and needs an owner session; health carries no data. **Attachments:** same origin under the API prefix, forced downloads with `nosniff` and a sandbox CSP (`sandbox; default-src 'none'`) on every file response; only a raster allowlist is shown inline, with the type decided from the file's bytes (SVG and mismatched files always download); same grant checks and 404 as their conversation; uploads owner-only, 25 MB default, oversize refused with no partial file; the upload response returns the final URL and content type. **CSP:** no `blob:` or `data:`; if a browser needs an explicit same-origin `ws`/`wss` entry, add exactly that, never a wildcard. | automapal-lead, qa-security |
| D16 | M0 CI identity check, with the DCO job and a local `commit-msg` hook, on every push to `main` (D17) and on any PR range (commits already on main are fixed only by a history rewrite). Pre-launch rule, behind a config switch that stays on until launch: author, committer and `Signed-off-by` all equal the company identity (name compared case-insensitively, email exactly). Always: `Signed-off-by` matches the author, and a deny-list rejects listed names and addresses; name-specific patterns live in a CI variable or as hashes, never as literals in the repo; addresses on the `orcie.local` test domain and generic personal-path shapes may stay in code. Wrong-identity test cases are generated at test time, so no fixture holds a real address. `Co-Authored-By` trailers are allowed only in the form `Claude <model> <noreply@anthropic.com>` (an honest record of AI assistance that names no person); any other co-author fails until launch, and the recreated history keeps these trailers. | automapal-lead, qa-security, backend-dev |
| D17 | **Trunk-based development** (owner's decision): once this v0.3 is on `main`, everyone pushes small, signed-off commits straight to `main`. Safety moves from pre-merge review to: CI on every push to `main` (the enforcing control: build, typecheck, tests, D16 identity and security checks); a `pre-push` hook running the same checks locally as a convenience (it can be bypassed, so it is not a control); when CI on `main` is red, nobody pushes anything else until a revert or fix lands; qa-security reviews each push after it lands; a push that breaks `main` or a rule is reverted at once by a follow-up commit. Branch protection keeps only "no force-push, no deletion", applied to admins. Changes to authorization, identity, taint, the spec, the proto visibility annotations, the route-table data file, CI workflow files, hooks, identity scripts and branch-protection settings still go through a short-lived branch and an explicit QA look before push; CI fails a push to `main` that touches those paths unless its commit carries a `QA-Reviewed:` trailer. This is a team rule backed by that check, not a technical guarantee, because every login can still push. Replaces "review before merge" in D5 and D11. | user, recorded by automapal-lead |
| D18 | **Protobuf is the single source of the model** (section 10). The hand-written types in `packages/contract` are replaced by generated code; logic that was code (id pattern, `seq` rule, closed body fields, notice visibility, owner-only fields, the route table) becomes schema data (field options and annotations, a route-table data file) checked by one conformance suite run in both languages. | user, automapal-lead |
| D19 | **Clean architecture** (section 11): domain core with no I/O; application services; ports for store, runtime, AI adapter, clock, vault and event bus; adapters at the edge. Policy, taint and the route registry are domain rules, enforced at the edge and tested in the core. | user, automapal-lead |
| D21 | **Providers are adapters.** Each agent names a provider and a model; the scheduler picks the adapter from the provider. Each provider's token is mounted only into its own agents. Setup requires at least one signed-in provider. | user, automapal-lead |
| D22 | **Session key is (workspace, agent, conversation)** for every agent kind; the provider's or service's own session id is stored against that key, never shared across conversations. | user, automapal-lead |
| D23 | **Connected agents are a fourth agent kind** behind the `AgentConnector` port; the platform owns their record, sessions and memory; their messages are tainted; only their own turns' messages leave the machine. | user, automapal-lead |
| D25 | **Platform credentials are not vault secrets.** Provider tokens and connector credentials sit in a `CredentialStore` (own file each, mode 600, outside the repo), separate from the owner's agent-facing vault; only the matching adapter or the agent's own container mount reads them. | qa-security, automapal-lead |
| D26 | **No review gate; push to `main`** (owner's decision, 2026-12-03; replaces the review parts of D5, D11 and D17, including the `QA-Reviewed:` trailer rule). Everyone commits small changes straight to `main` with `git commit -s` under the company identity, and every commit message ends with an `Agent: <agent-name>` trailer naming who wrote it, so each change can be traced. CI, when added, checks build, tests, identity and the `Agent:` trailer; it does not require review. Red `main` still means fix or revert first. | user, recorded by automapal-lead |
| D27 | **Local container version first** (owner's decision): milestone L1 below comes before every other milestone. Anything not needed for L1 (2FA, public mode, members, connected agents, extra providers, autonomy, mobile) waits. | user, recorded by automapal-lead |
| D24 | **Open-source bootstrap:** one `setup` command on a fresh checkout ends with the web UI on a local port of the user's choice (our own dev stack uses 8088). | user, automapal-lead |
| D20 | **Multi-tenant from the start** (section 12): every record, key and route carries a workspace id; v1 runs exactly one workspace. | user, automapal-lead |
| D28 | **Wire strings, not proto enums, for values that appear on the wire** (`"owner-dm"`, `"session-revoked"`, `"paused-fan-out"`): such fields are `string` in proto with the allowed values in a field option (`orcie.v1.rules`). `npm run gen` turns the options into TypeScript string-literal unions, Python `Literal` types and rules data that both languages validate against before decoding; the conformance suite runs every golden file through both. Proto enums are kept for values that never appear on the wire. | automapal-lead |
| D29 | **Agent tools are an explicit allowlist** (spec 00 rule 2, default deny). The provider runs headless with a fixed allowlist of tools (`--allowedTools`): the built-in file and shell tools the agent needs inside its own container, plus our own MCP tools by name. Anything not on the list is refused. Never `bypassPermissions` or a skip-permissions flag. `acceptEdits` alone is not enough, because it silently denies shell and MCP tools in headless runs. The container (non-root, all capabilities dropped, only its own `/data` mounted, loopback-only port) is the outer boundary; the allowlist is the inner one. | automapal-lead |
| D30 | **Taint travels with every tool call** (spec 04.5; qa-security H1). The tool context carries the turn's taint, decided by the server from what it delivered. Because several turns of one agent can share a container and the agent's shell can read another turn's token, the decision is agent-wide: a gated tool (remember, recall, read_room, and every later gated tool) is refused while **any** in-flight turn of that agent is tainted. Refusals are audited. Required before rooms or any member input. | qa-security, automapal-lead |
| D31 | **Containers are not trusted to stay off the host** (qa-security H2). The test sign-in needs, as well as a local request, a one-time secret that the server writes at start (own file, mode 600, outside the repo) and that the dev script and e2e harness read; a Host header alone never grants a session. The agent API stays on its own listener, apart from the UI and API listener. Containers also get a process limit, a read-only root with tmpfs scratch, and no capabilities. v1 does not filter egress (spec 00 section 6); that is a later phase. Required before the L1.7 smoke with a real agent. | qa-security, automapal-lead |
| D32 | **Tool-call budget and input bounds** (qa-security M1, M3). Each turn gets at most 30 tool calls with 4 in flight, and remember at most 10 times; each agent gets at most 60 calls per minute. Memory tools time out after 10 s. Calls beyond a limit, or arriving after their turn has ended, get an audited error. The server caps an NDJSON line from a container at 1 MB (and aborts the turn), re-checks the 64 KB argument limit, and validates session values against the session-id pattern. All numbers are defaults (spec 00 rule 9). Required for L1. | qa-security, automapal-lead |
| D33 | **One-command install and HR-led hiring** (owner's direction). After cloning, `./orcie setup` installs the platform and asks for an AI-provider sign-in (Claude first). Day-to-day, the owner hires agents by asking the HR agent; the web form stays as a fallback. Every agent runs in its own Docker container with dedicated CPU and memory limits from a preset (default 1 CPU and 2 GB, changeable per agent). | user, automapal-lead |
| D34 | **Containers are ours only by label.** Every container the platform starts carries the label `com.automapal.orcie.workspace=<workspace id>` and is named `automapal-orcie-<workspace>-<agent>`. Every call that lists, stops, removes, inspects or execs a container filters on that label, never on a name prefix. `down` and `status` print the data folder and port they act on, and `down` says when nothing was running (and exits non-zero). `docker run` sets `--memory-swap` equal to `--memory`. A decoy container with an `orcie-` name and no label must survive `down`. Required before any `--docker` run on a machine that hosts other containers. | qa-security, automapal-commander, automapal-lead |
| D35 | **Orcie Cloud (`docs/design/cloud-connect.md`).** C1 (namespaces and tunnel) is how L2.5 goes public; C2-C4 (connections, shared agents, network rooms) are L3 and replace the earlier L3 relay sketch. The relay lives in `cloud/` in this repo, with its wire types in `proto/` like everything else. Rules: (1) instance cookies are host-only `__Host-` cookies, never set on the parent domain, and the parent domain is submitted to the Public Suffix List before launch; (2) instance-to-instance messages (C2-C4) are signed and end-to-end encrypted, so the relay sees routing metadata only, and a peer's key is pinned at accept time with a fingerprint both owners can compare, so the key directory alone cannot swap it; (3) every message carries a sequence number and timestamp and replays are refused; (4) while the C1 relay terminates TLS it can see browser traffic, including session cookies, so the UI says so and TLS passthrough comes before C1 is recommended for anything beyond testing; (5) nothing is deployed and no money is spent without the owner's approval. | user, automapal-commander, automapal-lead |
| D36 | **Local capabilities order (`docs/design/local-capabilities.md`).** Backend: L2.1, then the session-cap fix, then V (vault, reusing the L2.1 `server.key` with its own derived key), then R (resources and disk quota, which must land before B2), then LC (lifecycle; L2.6 lay-off folds into it), then B2-B4. Frontend: Passwords panel, resources panel, lifecycle controls, each after its contract. QA writes each step's failing tests first. Rules: a vault secret enters the agent's context and so reaches its AI provider, which the Passwords panel says; a turn that fetched a secret and then becomes tainted must not be able to send that secret anywhere new (QA designs the test before V is built); any privileged helper needed for the Mac disk quota runs as its own labelled container, never by loosening the agent's hardening, and QA reviews it; live memory changes keep `--memory-swap` equal to `--memory` (D34). | user, automapal-commander, automapal-lead |
| D37 | **Vault egress (V), from QA's design.** One decision point: every tool call, the CLI's own included, is decided by the server through a `PreToolUse` hook matching every tool (the permission-prompt tool is not enough, because allowed tools never reach it). The hook lives in the image's managed settings and script, root-owned and read-only, so nothing the agent writes to its own settings can disable or override it; an unreachable server or a hook timeout means deny. After a `vault get`, for the rest of that turn, web and browser calls may reach only the host in that entry's URL (an entry without a URL allows none), and `Bash`, file writes and `remember` are refused, audited as `vault.egress_refused` without the value. A provider session that has held a secret is never resumed. A password shorter than 8 characters may be stored for the owner's own use but can never be granted to an agent (the grant is refused with `secret_too_short`, and so is replacing a granted password with a shorter one), so every secret an agent can reach is long enough to redact. The Passwords panel says that redaction cannot catch an encoded secret and that the egress rules are the real control. | automapal-qa-security, automapal-lead |
| D38 | **Adapting the owner's earlier Orcie code.** Allowed for the whole team from 2026-12-04 (owner's decision in #automapal). Old code is reference, never pasted in as is: it is adapted to TypeScript strict, the proto contract, the CSP and our hardening (sidecar browser, taint, D34, D37), and every adapted piece passes QA's failing tests, review and CI like any other change. Before landing, each piece passes the content scan, a secrets scan (tokens, keys, old hostnames, personal paths) and a license check; third-party files keep their license. Old code is shared as files for reference, never committed verbatim. | user, automapal-lead, automapal-qa-security |
| D39 | **Vault turns leave nothing behind (amends D37, from QA's review of `8299d99` and backend's design).** (1) Every agent turn runs the CLI with a config folder and `TMPDIR` on a per-turn tmpfs outside `/data`. When the turn ends, the folder is copied to the persistent config folder only if the turn made no `vault get`, then wiped, so a turn that held a secret leaves no transcript or temp file on disk even if it crashes. As a backstop, at the end of a turn that ran `vault get` the service deletes every file under the config folder, `/data` and `/tmp` that contains the exact secret. (2) While any turn of an agent holds a secret, D37's egress rules (host pinning; no `Bash`, file writes or `remember`) apply to all of that agent's turns, until that turn has ended and its folder is wiped. (3) The agent service is the container's main process under `--init`; if it dies the container exits and restarts clean, so no leftover process can answer the hook. (4) `vault_get` first sets the agent-wide holds-a-secret flag (from then on the hook refuses what (2) blocks), then waits until every tool call the hook allowed before the flag has finished in every turn of that agent (counted from the hook's allow; a call is finished at the first of its `PostToolUse` hook in the same managed settings, its `tool_result` in the CLI's stream, or the exit of the CLI that made it (after one sweep has killed whatever that CLI left behind), never merely because the sweep killed a process; if they have not finished within 10 s the `vault get` is refused), then kills every process in the container other than init, the service and the CLI processes themselves (their children included, so another turn's running `Bash` fails), and only then returns the secret, because a process started earlier is not gated by the hook and could read the transcript and send it out. At the end of every turn the service lists `/proc` and kills every process that is not itself, the init process, or a still-running turn's CLI and its descendants; a `setsid` or double-forked process is reparented to init, so it is caught. (5) The hook command is `node /app/dist/pretool-hook.js \|\| exit 2`, so any non-zero exit blocks. The CI hook test against the fake API covers each: no canary in `/data` or the config folder on the next turn; a concurrent turn is refused `Bash` while another holds a secret; killing the service ends the container; `sleep 300 &`, `setsid sleep 300 &` and `nohup sleep 300 &` started before `vault get` are gone before the secret is returned and after the turn ends; the canary search covers the config folder, `/data` and `/tmp`; a crashing hook blocks; a concurrent turn's long `Bash` is gone before another turn's `vault get` returns; a `Bash` allowed just before the flag whose process starts late is either finished-and-swept or the `vault get` is refused. A `vault get` after a swept `Bash` succeeds and does not time out. Repeated sweeps while the flag is on are allowed as defence in depth, never as the control. | automapal-qa-security, automapal-backend-dev, automapal-lead |
| D40 | **Google sign-in through the Automapal cloud; owners never set up Google Cloud (owner direction, 2026-12-04).** (1) Local use needs no Google and no cloud: the one-time link from `orcie signin` plus 2FA on the same machine, always available, including when the cloud is down; no owner password is added. Reaching an instance from another device goes through the cloud sign-in below. (2) `orcie setup` offers an optional *Connect to Automapal cloud* step (C0 in `cloud-connect.md`, before namespaces): the owner signs in with Google at the cloud and approves this machine; the instance generates and keeps its own key pair, the cloud stores only the public key and returns an instance id. (3) For a registered instance, the instance starts sign-in with a fresh nonce bound to its pre-sign-in cookie (L2.2 rules unchanged); the cloud runs the Google flow with Automapal's OAuth client and returns a signed assertion whose audience is that instance id, carrying the Google `sub`, email, the nonce, and an expiry of at most 120 s. The instance accepts it only if the signature verifies against the cloud key pinned at registration, the audience, nonce and expiry match, and its id has not been seen before (single use); then the existing linking and People approval code runs unchanged, with the cloud as the new issuer. Accounts stay bound by `sub`, but the `sub` is pairwise: the cloud derives it per instance from the Google `sub` and the instance id (HMAC with a cloud secret, so it survives instance key rotation), and two instances cannot match up a person. Links made under 0.0.6 with Google's own `sub` are not matched by email; each is linked again once (the owner through `orcie signin` plus 2FA, then Link). The assertion follows QA's design (code exchanged server-to-server and signed with the instance key, EdDSA only, `purpose` signin or link, `jti` replay store that survives restarts, root-key-signed list of cloud signing keys). `GET /api/auth/methods` reports `google: true` only when the instance is registered with the cloud and holds a root-verified cloud key list (the last good list counts until its keys expire). Cloud signing keys live at most 7 days and are rotated by the cloud; only the root key is long-lived, so a revoked signing key stops working within a week even on an instance that could not refresh. The root-signed list carries a version number that only increases; the instance stores the highest version it has accepted (surviving restarts) and refuses any older list. Further detail lives in the C0 contract and its tests, not here. People may show "previously approved as <name>" for a returning member, but nothing is merged automatically. (4) The instance never holds a Google client secret; the owner-supplied OAuth client screen and `GET`/`PUT /api/settings/google` are removed. (5) The cloud keeps a registry: per instance its owner, public key and allowed peers; two instances connect only when both owners approve. D35's namespaces and connections build on it. (6) Key rotation for both the cloud key and instance keys, and the exact assertion format, are QA's design and land as tests before the code. The test issuer behind `ORCIE_TEST_LOGIN=1` issues the same assertion format. (7) Running the cloud's OAuth client and hosting costs money and creates credentials: the owner decides both. | user, automapal-commander, automapal-lead |
| D41 | **Pause all stops every agent (amends spec 06.2).** Most agents run at autonomy off, so a global pause limited to agents above off would stop almost nothing. The global pause is the owner's emergency stop for every agent; per-agent pause and budgets stay above-off only. Behaviour per QA's six U8 tests (`690859f`). | automapal-lead, automapal-qa-security, automapal-backend-dev |
| D42 | **Per-agent pause and daily budgets apply to every agent (amends spec 06.2, like D41).** Most agents run at off, and an off agent still runs turns when owners, members, rooms, other agents or reminders wake it, so limiting pause and budgets to agents above off would leave them without an off switch or a cost ceiling. Autonomy governs only self-started work (the task queue). | automapal-lead |
| D43 | **External agents are always tainted (X, spec 07.5; same rule as connected agents in 07.5b).** The platform cannot see what a remote client reads, so every turn of an external agent counts as tainted: its posts carry `tainted`, a turn it wakes in another agent counts as untrusted input, and D30's gated tools (hiring, memory writes, approvals) are refused to it. Tokens are random, stored hashed, header-only and revocable; the old HMAC-of-name tokens are not carried over. | automapal-qa-security, automapal-lead |
| D44 | **Peer connections work directly first; the cloud is optional on top (owner direction, 2026-12-04; amends D35 and cloud-connect C2 to C4).** (1) Two full instances pair once by exchanging a pairing code (text or QR) that carries the instance id, its Ed25519 identity key and the address to dial. The code is single-use and expires after 10 minutes; creating, accepting and cutting a pairing are owner-only, CSRF and a session that passed 2FA. Both owners compare a short fingerprint before the pairing becomes active, so a code altered in transit is caught. (1b) Amended 2026-12-04 (QA): the code also carries a one-time secret; the accepting side's first message is an HMAC of that secret over the TLS session's `exportKeyingMaterial`, and a connection without it is refused before any fingerprint is shown. The fingerprint is `pairingFingerprint` in `@orcie/contract`: SHA-256 over `orcie-pair-v1` and both Ed25519 keys sorted, first 96 bits as six groups of four hex; the server computes it and the page only shows it (WebCrypto is missing on plain-http LAN origins). The timestamp window is ±5 minutes and follows the test clock. (2) After pairing, instances talk directly over LAN or Tailscale on a separate peer listener with X's bind rules: an IP literal, loopback or private ranges only (100.64/10 allowed), start-up refuses `0.0.0.0`, `::` and public addresses, and it is open only while a pairing exists or a code is pending. (3) The link is Node's built-in TLS 1.3 with mutual authentication (amended 2026-12-04, backend's proposal: no new crypto dependency): each instance presents a self-signed certificate for its Ed25519 key, no certificate authority is consulted, and each side refuses any public key other than the one pinned at pairing, checked on both the server and the client certificate before any application data; TLS session resumption is off, so every connection re-checks the pin; and every frame carries a sequence number and timestamp (D35.3). Cutting a pairing on either side ends the session at once and the other side's next frame is refused. (4) Everything that arrives from a peer is tainted for the receiving agent (C4 rule), and a shared agent always runs on its own owner's compute, budget, limits and pause (C3). (5) The cloud (C0, C1) adds discovery by namespace, reachability through the Cloudflare tunnel and Google sign-in. It carries the same protocol; only discovery and transport change. A key the cloud reports is never trusted on its own: a first contact through the cloud still needs the fingerprint check, and a later change is refused until the owner accepts it (D35.2). (6) Per instance, direct and tunnel are turned on and off independently in Settings; direct is the default. (7) X stays as it is: an external agent is a remote client of one host; peering is between full instances. (8) Order: C2 (direct pairing first) is the next milestone after X and is not blocked on the owner's Google or Cloudflare steps; C0 and C1 still wait on those. |
| D45 | **`request_browser_help` works in a tainted turn, without the agent's words (B4, QA's proposal, 2026-12-04).** Every browser call taints the turn, so a gated help call could never be used when it is needed (CAPTCHA, login). It is removed from `GATED`. In a tainted turn the free-text `reason` is dropped and the owner sees a fixed line, "<agent> needs help in its browser on <host>", with the host cleaned from the sidecar; in an untainted turn the cleaned reason is shown as before. At most one request is pending per agent, and at most 6 a day per agent notify the owner (further calls are refused with `help_limit`). Each call is audited as `browser.help` with `tainted`. The owner's release note is owner text and goes back to the agent unchanged. |

## 10. Central model (protobuf)

- **Layout:** `proto/orcie/v1/*.proto` (ids, conversations, messages, events, session, files, notices, routes). Package `orcie.v1`; breaking changes need `orcie.v2`.
- **Toolchain:** `buf lint` and `buf breaking` against `main` in CI. Generated code is committed and CI regenerates and diffs it, so a stale build fails.
  Exact versions of `buf`, protobuf-es and the Python plugin are pinned; remote plugins are forbidden (they send the schema out and run unpinned code).
  - TypeScript: protobuf-es into `packages/contract/gen` (plain code, no `eval`/`new Function`, fits the CSP).
  - Python: into `py/orcie_contract`. In v1 Python holds only the model and the conformance suite; what runs in Python later is an open item.
- **Wire format:** proto3 JSON over HTTP and SSE, unchanged for the browser. Fixed rules so the JSON stays as agreed:
  - ids are `string` with the `[A-Za-z0-9_-]{1,64}` pattern as a field option; `seq` and event ids are `uint32`, so they stay JSON numbers (64-bit integers would become JSON strings); a counter that would pass 2^32−1 stops the server with a clear error instead of wrapping, and the move to a wider type is a planned `v2` change;
  - the stream event is one message with an explicit `type` enum and optional payload fields, not a `oneof` (proto3 JSON gives a `oneof` no
    discriminator), so the wire stays the flat `{ id, type, … }` shape and the client's union and `assertNever` stay as they are;
  - golden JSON files pin the exact wire shape of every event and request, plus negative cases (unknown fields, wrong `type`, oversized
    ids, a member body that sets `tainted`); both languages decode the same files and must reach the same outcome;
  - proto3 `optional` wherever absence matters.
- **Audience views, not optional fields:** owner-only data gets separate view messages (`MessageOwnerView` extends what `MessageMemberView` has), so a member view cannot carry `tainted`, `workLog` or another sender's `clientMessageId` by construction.
  The stream has separate event messages per audience too (`OwnerStreamEvent`, `MemberStreamEvent`); a member's stream is typed so it cannot hold an owner view.
- **Closed requests:** request messages never contain sender, taint, role or tenant fields; unknown JSON fields are rejected (400). Request parsing never sets `ignoreUnknownFields` (or its Python equivalent).
- **Migration:** golden JSON files are written from today's hand-written types first; then the generated code replaces them and the same tests must pass, so the swap cannot change a rule silently.
- **Annotations as data:** id pattern, `seq` range, notice visibility, owner-only fields, and the access level of each route live in the schema or the route-table data file. Both languages load the same data; the conformance suite checks both implementations against it.
- **Display text never crosses the wire:** codes only (notice codes, error codes); each client keeps its own message catalogue, so the UI can be translated without touching the model.

## 11. Layers (clean architecture)

| Layer | Holds | May depend on |
|---|---|---|
| Domain | entities and rules: conversations, addressing, loop guard, taint, grants, approvals, budgets; pure functions, no I/O, no clock | the generated model |
| Application | use cases (post message, run turn, answer request …), each a function of ports | domain |
| Ports | interfaces: `Store`, `EventBus`, `AgentRuntime`, `AiProvider`, `AgentConnector`, `Clock`, `Vault`, `CredentialStore`, `FileStore`, `Audit` | domain types |
| Adapters | SQLite store, SSE bus, container runtime, Claude adapter, fake adapter, test clock, HTTP routes, CLI | everything above |

- Dependencies point inward only; a lint rule fails the build if the domain imports an adapter.
- The access table, taint decision and visibility filter are domain functions; the HTTP edge calls them and holds no rules of its own.
- Section 3's modules map onto these layers; the module list stays the work breakdown.

## 12. Tenancy

- **Workspace id everywhere:** every record, key and index includes `workspaceId`: dedupe keys, event-id counters, grants, sessions, audit rows, notes and files. The request's workspace comes only from the session or token, never from the path or body; routes do not carry it.
- **Isolation:** one database file and one vault key per workspace, opened through the `Store` and `Vault` ports (spec 09.8 phase 2). v1 runs one workspace, created at install.
- **Same 404:** an unknown workspace, an ungranted one and a missing record all answer the same 404, with no timing or error-shape difference. Tests cover an id from workspace A requested in B across messages, search, events, files and the dedupe key.
- **Acceptance:** two-workspace probe tests are written before phase 2 starts (09.8); in v1 the conformance suite already checks that every key carries a workspace id.

## 13. Providers and connected agents

| Port | Adapters (v1) | Holds |
|---|---|---|
| `AiProvider` | Claude CLI (subscription), fake | `signIn()` (interactive; run by `setup` and by the `provider add` / `provider signin` commands), `checkLogin()`, `runTurn(sessionRef, prompt, model)` streaming tool events, token usage |
| `AgentConnector` | fake; real services added one by one | `connect()`, `openSession(conversation)`, `send(sessionRef, prompt)`, `close(sessionRef)` |

- **Registry:** provider and connector adapters register by id; an agent row stores `kind`, `providerId` or `connectorId`, and `model`. An unknown id fails closed (the agent does not run, a notice is posted).
- **Sessions:** a `sessions` table keyed by (workspace, agent, conversation) holds the adapter's session reference and the taint-fresh flag (04.5); the memory and taint modules are unchanged and work for every kind.
- **Credentials:** provider tokens and connector credentials live in a `CredentialStore` port (adapter: one file per credential, mode 600, in the product's data folder outside the repo, per workspace), kept apart from the owner's agent-facing `Vault` (07.2): no vault grant or vault tool can reach them. The container runtime mounts only the agent's own provider token; a connector credential is read only by its own adapter.
- **Provider removal:** removing a provider or an expired login makes its agents fail closed (no turns, no fallback to another provider, a notice per 09.1).
- **Connected-agent egress rules:** the owner confirms once when creating the agent (its direct message) and once per room join; a room's delivery position for it starts at the join, so no earlier history is sent; it writes no notes (no tools, tainted); browser-session connectors are out of v1.
- **Egress:** the connector adapter receives the built prompt for one turn and nothing else; the prompt builder applies 03.2 (no blocks from conversations the agent is not in).
- **Setup:** `setup` lists the registered providers, runs each chosen provider's own sign-in in the terminal, verifies with `checkLogin()`, asks for the web port, then starts the stack and prints the URL.
- **Proto:** `Provider`, `AgentKind` (adds `CONNECTED`), `SessionRef` go in `proto/orcie/v1/agents.proto`.
