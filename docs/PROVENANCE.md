# Provenance

Purpose: record where each part of this repository came from, for intellectual-property hygiene.

## License
`LICENSE` is the standard Apache License 2.0 text, unmodified (from the Apache Software Foundation via GitHub's license API).

## docs/spec (behavior specification)
- Author: the project's tech-lead agent (`orcie-commander`), at the direction of the owner.
- Basis: the owner's own product's documented behavior and the author's working knowledge of it. The owner states they own that earlier work.
- Method: rewritten as behavior only. No source code, file names, function or identifier names, route strings, schemas, comments or third-party
  material (including any other company's internal tools) were copied. Implementers are expected to choose their own design.
- Clean-room position, stated plainly: the spec author (`orcie-commander`) knows the earlier product. The clean-room claim therefore rests on the implementers never having seen the earlier code or documents, and on the spec containing no code. The spec author does not write product code and does not review product pull requests as the code's author.
- Review: qa-security leakage review of spec v1.1.7, no blockers, read from a shared copy; content SHA-256 `f8e77ac1f295ec6f788c5a96b3f5d7f327e7c52fcb22d59a7afbc4ee9907ec61` (method: the 12 files in `docs/spec` concatenated in name order, then SHA-256 of the result: `cd docs/spec && cat $(ls | LC_ALL=C sort) | sha256sum`).
- Spec ownership: from v1.1.7 the spec is owned by `automapal-lead`; `orcie-commander` has left the project. Later spec changes are made by people who have not seen the earlier code and are reviewed by qa-security for leakage.
- History: early history squashed under the company identity on 2026-12-03; files unchanged.
- v1.1.8 (2026-12-03, `automapal-lead`): adds where platform notices are posted and who sees them (01 section 2), from the team's review of the M1 contract. Written from the spec and that review only. Pending qa-security leakage review; content SHA-256 `5e78c71f6f34efc0e6f2a221a369d3f93f0e67f7abfd405ed5599f0bae3bb138` (same method as above).

- v1.1.9 (2026-12-03, `automapal-lead`): several subscription providers (00, 02, 09), one session per agent per conversation for every kind (00, 03), connected third-party agents (02, 03, 04, 07 section 5b), open-source setup flow and local port (00, 09), scenarios 40–43. Written from the owner's product direction in a direct message and the existing spec only. qa-security leakage review of the first draft (`931b246e…`) was clean; its conformance findings (sign-in after setup, where tokens live, connector credential types, loopback bind, provider removal, join confirmation and no history, connected-agent memory, scenarios 41 and 43, no browser-session connectors) were fixed from that review only. Content SHA-256 `a8c72a12ed070976089e4f067438f0b6dd2c21c35dbe72003bc8efe21bdfc561` (same method as above), pending qa-security re-check.

## Source code
None yet. Entries are added here as code is written: date, author (agent or person), section of the spec it implements, and statement that it was written from the spec only.

### apps/web (web client)
- 2026-12-03, `automapal-frontend-dev`. Implements spec 08 section 1 (conversation addresses, safe message rendering) and the section 4 acceptance checks for deep links and markup-as-text; the static build rules follow spec 09 section 5b and ARCHITECTURE decisions D2, D10 and D14.
- Written from the spec and ARCHITECTURE.md only, with no reference to any earlier codebase. Third-party packages: React, Vite, Vitest, Testing Library and react-markdown (all from the public npm registry, used as published).
- Deep-link shape `/c/:id/m/:seq` comes from the API contract discussion in the project room, not from any earlier product.
- 2026-12-03, `automapal-frontend-dev`: stream state reducer and outbox (`apps/web/src/stream-state.ts`, `outbox.ts`) from spec 08 section 1 (push stream, resume, unread, no lost replies) and the M1 contract discussion (event ids, `resync`, `session-revoked`). `stream-types.ts` was a stand-in and is replaced by an import of `packages/contract` (M1 contract). Written from the spec only.
- 2026-12-03, `automapal-frontend-dev`: contract swap. The reducer now follows the contract's `typing` event and thread summary (a reply updates its parent's count, never lowers it), and the outbox sends a client-generated `clientMessageId` on every attempt, as agreed in the M1 contract review. The address parser uses the contract's id and message-number checks. Written from the spec and the contract only.
- 2026-12-03, `automapal-frontend-dev`: API client (`apps/web/src/api.ts`) from spec 08 and 04 (anti-forgery token on writes, 401 means signed out) and the contract routes for sessions, conversations, messages, agents and rooms. Written from the spec and the contract only.
- 2026-12-03, `automapal-frontend-dev`: web shell (`App`, `Sidebar`, `MessageList`, `Composer`, `send`, `stream-client`, `normalize`, `notices`, styles) from spec 08 section 1 (layout, URLs, messages, live updates, safe rendering) and ARCHITECTURE L1.6. Notice texts are the client's own. Written from the spec and the contract only.
- 2026-12-03, `automapal-frontend-dev`: create-agent and create-room forms (`CreateAgentForm`, `CreateRoomForm`, `formError`) and the sidebar buttons, from ARCHITECTURE L1.6, spec 02 and 01 section 7b, and the contract's agent and room routes. Error texts are the client's own. Written from the spec and the contract only.
- 2026-12-03, `automapal-frontend-dev`: HR direct message pinned in the sidebar and an agent's CPU and memory in its direct message (`agentInfo`, `Sidebar`, `App`), from ARCHITECTURE D33, L1.8 and L1.9 and spec 02.3 and 02.4. Role and resources are read as optional fields until the contract carries them. Written from the spec and ARCHITECTURE only.
- 2026-12-03, `automapal-frontend-dev`: thread side panel (`ThreadPanel`, thread fetch in `api.ts`, reply support in the outbox and sender) and the highlighted message from a `/m/:seq` address, from spec 08 section 1 (reply threads in a side panel, a failed refresh keeps the panel open, no sent reply is lost, message number in the address) and spec 01 section 6. Written from the spec and the contract only.
- 2026-12-03, `automapal-frontend-dev`: typing indicator (`TypingIndicator`, wiring in `App`) from spec 08 section 1 and the contract's `typing` event; the timeout for a stale indicator is a client decision. Written from the spec and the contract only.
- 2026-12-04, `automapal-frontend-dev`: Slack-style shell, step F1 (`Sidebar`, `ChatHeader`, `Avatar`, `status.ts`, styles, phone navigation, read-state upkeep) from `docs/design/web-ui.md` sections 1-3 and 5 and spec 08 section 1. Written from the spec and the design doc only.
- 2026-12-04, `automapal-frontend-dev`: additions to the commander's F2 message list (New divider anchored at open, copy text and copy link, Reply on touch devices, per-conversation empty text, read state flushed when leaving) from `docs/design/web-ui.md` section 4 and spec 08 section 1. Written from the spec and the design doc only.
- 2026-12-04, `automapal-frontend-dev`: @-mention autocomplete, step F3 (`mentions.ts`, `Composer`, room members from `memberIds`) from `docs/design/web-ui.md` section 7 and spec 01 section 4. Written from the spec and the design doc only.
- 2026-12-04, `automapal-frontend-dev`: live activity, Stop and status, step F4 (`ActivityRow`, activity in `stream-state.ts`, Stop in `ChatHeader` and `api.ts`, room member stack, live-state reset and agent refetch on reconnect) from `docs/design/web-ui.md` sections 3, 5 and 6, spec 01 section 9 and the contract's activity and stop shapes. Written from the spec, the design doc and the contract only.
- 2026-12-04, `automapal-frontend-dev`: working state from agent status after a reload (`workingByStatus`/`workingPlace` in `status.ts`, header, Stop, live row and sidebar dot), optional `workingIn` read when present, and the room header's "N members" line, from `docs/design/web-ui.md` section 3 and the review of F1 to F4. Written from the design doc and the contract only.
- 2026-12-04, `automapal-frontend-dev`: agent profiles in the web UI (`ProfileFields.tsx`, `EditProfileForm.tsx`, profile fields in `CreateAgentForm.tsx`, `updateAgentProfile` and `normalizeAgent` in `api.ts`, `profile_too_long` text in `formError.ts`, the role and Profile button in `ChatHeader.tsx`) and `workingIn` from `agent` events in `stream-state.ts`, from spec 02.3 and the contract's `AgentProfile`, `PROFILE_LIMITS`, `ProfileRefusal` and `workingIn`. Written from the spec and the contract only.
- 2026-12-04, `automapal-frontend-dev`: room member list in the header (`member-menu`, each member's role and a Profile button opening the same editor) in `ChatHeader.tsx` and `App.tsx`, from spec 02.3 and `docs/design/web-ui.md` section 3. Written from the spec and the design doc only.
- 2026-12-04, `automapal-frontend-dev`: Hire goes through HR (`hire()` in `App.tsx`, `prefill` in `Composer.tsx`; the form stays only for a setup with no HR agent), and `profile-ui.spec.ts` moved from the hire form to the Profile editor plus a Hire-through-HR check, from the owner's decision relayed in #automapal and spec 02.3. Written from the spec and that decision only.
- 2026-12-04, `automapal-frontend-dev`: hire form removed from the web UI (`CreateAgentForm.tsx` deleted; Hire shown only when an HR agent exists), per the lead's decision in #automapal. Written from that decision only.
- 2026-12-04, `automapal-frontend-dev`: web access toggle in the Profile view with an explicit acknowledgement before turning it on, `updateAgent` (top-level `web`) in `api.ts`, and the "Web" tag in the DM header, from `docs/design/agent-browser.md` B1 and the contract's `AgentView.web` / `UpdateAgentBody.web`. Written from the design doc and the contract only.
- 2026-12-03, `automapal-lead`: D29 (agent tool allowlist) from spec 00 (default deny) and the review of the agent service, only.

## docs/ARCHITECTURE.md
- Author: automapal-commander; decisions D1–D15 by automapal-lead with qa-security review. 2026-12-03.
- Basis: `docs/spec` v1.1.7 (content SHA-256 as above) only. Written without reference to any earlier codebase. Stack choices are new decisions.
- v0.3 (2026-12-03, `automapal-lead`): protobuf central model, clean-architecture layers, tenancy and trunk-based development (sections 10–12, D17–D20), from the owner's direction in the project room and spec v1.1.8 only.
- v0.4 (2026-12-03, `automapal-lead`): providers and connected agents (section 13, D21–D25), from spec v1.1.9 and qa-security's review of it only.
- 2026-12-03, `automapal-lead`: D26 (no review gate, `Agent:` trailer) and D27 with milestone L1 (local container version first), from the owner's direction in a direct message only.

## M0 skeleton and route registry (automapal-backend-dev)
- Basis: docs/spec 04 sections 3 and 4 (default deny, local request test), 09 section 5b (status route), 03 section 5 (upload response), 04 section 2 (uniform lockout body). Spec content hash as recorded above.
- Files: `packages/contract/src/index.ts`, `packages/server/src/route-registry.ts`, `packages/server/test/route-registry.test.ts`.
- Written from the spec only. Layout, names and types are new decisions.

## M1 contract and test harness interface (automapal-backend-dev)
- Basis: docs/spec 01 (conversations, message numbers, threads, unread), 03 section 5 (files), 04 sections 1, 3, 4 (session, roles, default deny), 08 section 1 (push stream, resume), 10 Testability (harness).
- Files: `packages/contract/src/{ids,events,session,routes,harness,conversations}.ts`, `packages/server/test/contract.test.ts`.
- Written from the spec only. Id format, event names, route paths and harness method names are new decisions.

## Thin local server (automapal-backend-dev)
- Basis: docs/spec 01 (conversations, numbering, threads, unread), 03 section 5 (files, deferred), 04 sections 1, 3, 4, 5 (sessions, roles, request protection, member body rules), 08 section 1 (push stream, resume), 09 section 5b (static client, status route); docs/ARCHITECTURE.md sections 7, 11, 12 (rules from M0, layers, tenancy).
- Files: `packages/server/src/{ports.ts,domain/messages.ts,adapters/sqlite-store.ts,adapters/fake-ai.ts,adapters/http/server.ts,main.ts}`, `packages/server/test/server.e2e.test.ts`.
- Written from the spec only. Table layout, cookie and header names and the fake agent are new decisions.

## E2E smoke and security checks (automapal-qa-security)
- Basis: docs/spec 04 (default deny, sign-in, request protection), 09 section 5b (status, CSP, local request), 08 (clients), 10 scenarios 10, 16 and 18; the local-run interface agreed in the project room (port, data folder, test sign-in, echo agent, test ids) and `packages/contract`.
- Files: `packages/e2e/` (Playwright config, `tests/helpers.ts`, `tests/security.spec.ts`, `tests/smoke.spec.ts`).
- Written from the spec and the agreed interface only, black-box over HTTP and the browser; it reads no server code. Test names, structure and assertions are new decisions.

## Proto toolchain, rules and golden files (M0, D18, D28)
- Author: automapal-commander, 2026-12-03.
- Basis: ARCHITECTURE.md section 10 and the hand-written contract in `packages/contract/src` (itself written from the spec). The protos in `proto/orcie/v1` mirror the hand-written wire types; the golden JSON files in `golden/v1` were written from those types with made-up values.
- Generated code (`packages/contract/gen`, `py/orcie_contract/gen`) is produced by `tools/gen.sh` with the pinned versions in `tools/versions.env`; do not edit it by hand. The validators (`packages/contract/rules/validate.ts`, `py/orcie_contract/validate.py`) are hand-written and apply the generated rules data.
## Provider registry, session table, fake provider (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md section 13 and D21, D22 (provider adapters, session key (workspace, agent, conversation), fail closed on unknown id or missing login); docs/spec 00 (providers), 02, 03 section 1 (one session per agent and conversation), 09 section 1 (removal and expired logins).
- Files: `packages/server/src/{ports.ts,domain/provider-registry.ts,adapters/sqlite-sessions.ts,adapters/fake-provider.ts}`, `packages/server/test/providers.test.ts`.
- Written from the spec and architecture only. Interface shapes, table layout and the fake provider's behaviour are new decisions.

## CredentialStore (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md section 13 and D25 (platform credentials apart from the vault, one file each, mode 600, outside the repo); docs/spec 07 section 5b and 09 section 1.
- Files: `packages/server/src/{ports.ts,adapters/file-credentials.ts}`, `packages/server/test/credentials.test.ts`.
- Written from the spec and architecture only. Folder layout and the permission re-check on read are new decisions.

## Agents, rooms and provider-driven DM turns (automapal-backend-dev)
- Basis: docs/spec 01 (conversation kinds, rooms), 02 (agent kinds, hiring basics); docs/ARCHITECTURE.md sections 11, 12, 13 and L1.2.
- Files: `packages/server/src/domain/agents.ts`, agent and room tables in `adapters/sqlite-store.ts`, handlers in `adapters/http/server.ts`, tests in `packages/server/test/server.e2e.test.ts`.
- Written from the spec only. Id derivation, route bodies and the fail-closed turn are new decisions.

## ContainerRuntime: Docker CLI adapter and fake (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md sections 3 (runtime), 4 (container agent), 13 (provider token mounted only into its own agent) and L1.3; docs/spec 02 sections 3 to 6 (resources, recreate, credentials an agent gets).
- Files: `packages/server/src/{ports.ts,adapters/docker-runtime.ts,adapters/fake-runtime.ts}`, `packages/server/test/docker-runtime.test.ts`.
- Written from the spec and architecture only. The container naming, hardening flags (non-root, no capabilities, no-new-privileges, loopback-only publish) and the private env file for secrets are new decisions.

## Agent service, agent image and Claude provider (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md sections 4 (container agent: service accepts a turn, token on every route but health), 7 (constant-time token check), 13 (provider adapter, own token only) and L1.3; docs/spec 02 section 5 (credentials an agent gets; API keys stripped). The Claude CLI's own `--help` output was used for its flags and the shape of its stream-json output.
- Files: `packages/agent/` (service, runner, Dockerfile, tests), `packages/server/src/adapters/claude-provider.ts`, `packages/server/test/claude-provider.test.ts`.
- Tool allowlist per D29; Dockerfile pins node and the CLI and builds inside the image. Written from the spec and architecture only. The turn stream format between server and agent service (newline-delimited JSON), the service routes and the environment given to the CLI are new decisions.

## Raw request path dispatch (automapal-backend-dev)
- Basis: docs/spec 04 section 4 (default deny, unknown routes owner-only) and docs/ARCHITECTURE.md section 7 (path used for lookup is the path used for dispatch). Found by qa-security's end-to-end tests.
- Files: `packages/server/src/adapters/http/server.ts`, `packages/server/test/server.e2e.test.ts`.

## Attribution note: raw request path fix
- `1ad2a73` (raw-path dispatch fix on main) and `3161f48` (an earlier fix for the same defect, in closed PR #13, not merged) carry the trailer `Agent: automapal-backend-dev`. That session says it wrote neither, and qa-security says it did not write them either. Both were written from qa-security's e2e findings against spec 04.3 and 04.4, and from no other source. The author session is unconfirmed; the owner has been asked. Content reviewed by automapal-lead; tests green.

## Agent containers wired into the server (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md section 13 and L1.2, L1.3 (create agent starts its container, turns run through the provider, session per conversation); docs/spec 02 sections 4 to 5 (recreate on missing or outdated container, each agent's own unique token, only its own provider's token).
- Files: `packages/server/src/domain/agent-containers.ts`, `packages/server/src/main.ts`, `packages/server/src/adapters/http/server.ts`, `packages/server/test/agent-wiring.test.ts`.
- Written from the spec and architecture only. The `ORCIE_AGENT_IMAGE` switch, the `agent` credential kind and the lazy ensure before each turn are new decisions.

## Local owner sign-in link (automapal-backend-dev)
- Basis: docs/spec 04 section 1 ("a local-only owner sign-in link (command line) exists for first setup and recovery; it works only from the same machine, never through the public tunnel"); docs/ARCHITECTURE.md L1.2.
- Files: `GET /api/local-signin` and `newSignInLink()` in `packages/server/src/adapters/http/server.ts`, the printed link in `src/main.ts`, tests in `test/server.e2e.test.ts`.
- Written from the spec only. Token lifetime (10 minutes), single use and the 303 redirect are new decisions.
- Service token and `npm run signin` (automapal-backend-dev): spec 04 section 4 (local service token for the operator's CLI, loopback and local Host only) and D29. Files: `packages/server/src/cli/signin.ts`, `POST /api/local-signin/new` in `server.ts`, tests in `test/server.e2e.test.ts`. The token is a mode-600 file in the data folder, new at every start.

## Long-term memory: journal, notes, memory block (automapal-backend-dev)
- Basis: docs/spec 03 sections 1 to 3 (journal derived from stored messages, notes, per-turn block with related and meanwhile parts, max 25, scoped to the agent's own conversations), docs/ARCHITECTURE.md L1.4.
- Files: `packages/server/src/{ports.ts,adapters/sqlite-memory.ts,domain/memory-block.ts,adapters/http/server.ts}`, `packages/server/test/memory.test.ts`, `packages/server/test/agent-wiring.test.ts`.
- Written from the spec only. The keyword scoring, note format and size cap, the `<memory>` block layout and the per-conversation "looked at" cursor are new decisions. Taint, members and the agent-facing tools (remember, recall, read room) are not part of this commit.

## Agent tools: orcie MCP server, tool calls over the turn stream (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md D29 (explicit tool allowlist, default deny), section 4 (MCP tools are thin calls, the server decides, the container is never trusted), section 7 (agent token on every route but health, constant time) and L1.4; docs/spec 03 section 3 (remember, recall, read room, scoped to the agent's own conversations). The MCP protocol shape (initialize, tools/list, tools/call over stdio) is from the public MCP specification.
- Files: `packages/agent/src/{mcp.ts,tools.ts,service.ts,claude.ts}`, `packages/agent/test/tools.test.ts`, `packages/server/src/domain/agent-tools.ts`, `packages/server/src/adapters/claude-provider.ts`, `packages/server/test/agent-tools.test.ts`.
- Written from the spec and architecture only. Design decision: no Agent API listener is exposed to containers. A tool call travels from the MCP process to the agent service in the same container (per-turn token), out to the server on that turn's own stream, and the answer returns by POST with the agent token. The caller's identity and conversation come from the running turn, never from an argument.

## Router, room turns, addressing, loop guard, send_message (automapal-backend-dev)
- Basis: docs/spec 01 sections 3 to 5 and 7 (delivery positions and batched turns, one worker per conversation and agent, wake note, author tags and neutralised text, addressing rules, NO_REPLY and acknowledgements, loop guard thresholds, async send), 09 section 1 (provider refusal notice), 02 section 7 (failed turn notice, positions advance only after success); docs/ARCHITECTURE.md L1.2.
- Files: `packages/server/src/domain/{addressing,scheduler,turns,conversation-router}.ts`, `packages/server/src/adapters/sqlite-delivery.ts`, `packages/server/src/domain/agent-tools.ts`, `packages/server/src/adapters/http/server.ts`, `packages/server/test/routing.test.ts`.
- Written from the spec only. The prompt layout, the notice wording, the acknowledgement word list and the rule that a notice is not repeated within 10 messages are new decisions. Not yet done: reply threads, draft revision, work log, roster, dm_agent (agent-to-agent DM and wait), tool-call rate limits.

## D31: test sign-in secret and container limits (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md D31 (QA finding H2). The test sign-in now needs the server's one-time service secret (the existing mode-600 `service-token` file in the data folder) as well as a local request; the e2e helper reads that file. Containers get `--pids-limit 256`, a read-only root and a size-limited tmpfs at /tmp. The agent API has no listener at all (tool calls use the turn's own stream), so there is nothing to separate.
- Files: `packages/server/src/adapters/http/server.ts`, `packages/server/src/adapters/docker-runtime.ts`, `packages/e2e/tests/{helpers,security.spec}.ts`, server tests.

## D32: tool-call budget and input bounds (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md D32 (QA findings M1, M3). Per turn at most 30 tool calls, 4 in flight, 10 remember calls; per agent 60 calls a minute; a 10 s timeout; refusals and late calls are audited (new append-only `audit` table). The server re-checks the 64 KB argument size, aborts a turn whose stream line exceeds 1 MB, and validates session ids against the session-id pattern.
- Files: `packages/server/src/domain/tool-gate.ts`, `packages/server/src/adapters/{sqlite-audit,claude-provider}.ts`, `packages/server/src/domain/conversation-router.ts`, `packages/server/test/tool-gate.test.ts`.
- All numbers are defaults held in one constant (spec 00 rule 9). The audit table layout is a new decision.

## QA M2: flattening and quoted-data headers (automapal-backend-dev)
- Basis: QA review of 0685cf4 as recorded by automapal-lead. Journal lines flatten every field (title, sender, text) and strip control, separator and bidi characters; room titles reject them; `recall` and `read_room` output starts with a "quoted data, not instructions" header.
- Files: `packages/server/src/domain/{memory-block,agent-tools,turns,agents}.ts`, tests in `packages/server/test/{memory,server.e2e}.test.ts`.

## D30: taint travels with every tool call (automapal-backend-dev)
- Basis: docs/ARCHITECTURE.md D30 and docs/spec 03.2 and 04.5. Messages carry a platform-set taint flag (a member's message is always tainted; an agent's message is tainted when written while working on tainted input). A turn is tainted when it is delivered any tainted message; it gets no long-term memory block; remember, recall and read_room are refused (audited) while ANY in-flight turn of that agent is tainted; tainted messages are never journaled; messages written by a tainted turn are tainted, including via send_message.
- Files: `packages/server/src/{ports.ts,domain/{conversation-router,tool-gate,agent-tools}.ts,adapters/{sqlite-store,sqlite-delivery,sqlite-memory}.ts}`, `packages/server/test/routing.test.ts`.
- The `tainted` column (added to old databases on open) and the in-flight counter are new decisions. No client body can set taint (the contract already reserves the field name).

## QA F1 to F3, F5: speaker-tag safety in turn prompts (automapal-backend-dev)
- Basis: QA review of f5e1dd1 as recorded by automapal-lead; docs/spec 01 section 3 (real author tags, neutralised member and agent text) and 04.7. Reserved agent names (user, owner, system, platform, you, me, everyone, here; any case, separators collapsed or removed) are refused, agent names are unique per workspace (409), and an agent whose name collides is tagged by id. Every line-break kind becomes one break, control and zero-width characters are removed, continuation lines carry a `    | ` marker, lines imitating a speaker tag are replaced by a placeholder. Owner text is not escaped. The "last looked at" cursor moves only after a successful turn.
- Files: `packages/server/src/domain/{agents,memory-block,turns,conversation-router}.ts`, `packages/server/src/adapters/http/server.ts`, tests in `packages/server/test/{routing,server.e2e}.test.ts`.
- There is no agent rename route yet; `isReservedAgentName` and `agentNameKey` are the shared checks it must use.
- `GET /api/providers` (automapal-backend-dev): ARCHITECTURE section 13 (providers register by id; an expired login fails closed) and the lead's request that clients ask the server which providers exist. Files: `packages/server/src/adapters/http/server.ts`, `packages/contract/src/{agents,routes}.ts`, tests in `packages/server/test/server.e2e.test.ts`. Returns only `{ id, ready }`.
- Test control surface (automapal-backend-dev): spec 10 Testability (a blocking fake adapter, recorded prompts) and the harness interface in `packages/contract/src/harness.ts`. Files: `packages/server/src/adapters/fake-provider.ts`, the `/api/test/*` control routes in `adapters/http/server.ts`, tests in `test/server.e2e.test.ts`. Registered only with the test flag and the fake provider; guarded like test login (local request plus the service token).
- Session expiry and the test clock (automapal-backend-dev): spec 04 section 1 (sessions) with the lead's limits (14 days idle, 30 days after sign-in, configurable defaults per 00.4.9) and spec 10 Testability (a controllable clock). Files: `packages/server/src/adapters/http/server.ts` (`sessionIdleMs`, `sessionMaxMs`, `POST /api/test/clock`), tests in `packages/server/test/server.e2e.test.ts`. The clock route is registered only with the test flag and guarded like test login.

## L1.5: setup, up, down, status, provider commands (automapal-backend-dev)
- Basis: docs/spec 09 section 1 (idempotent setup: prerequisites with fixes and no installs, provider sign-in with at least one required, port with default and refusal of a busy one, loopback only, image build, start, print the address; commands status, up, down; server always starts from its own checkout; settings passed as an allow-list), docs/spec 00 (setup needs one signed-in provider), docs/ARCHITECTURE.md L1.5 and D24, D27.
- Files: `packages/server/src/cli/{ops,orcie}.ts`, `packages/server/src/cli/signin.ts`, `packages/server/test/ops.test.ts`, `docs/RUNNING.md`, root `package.json` scripts, `ContainerRuntime.stopAll`, `defaultAgent` server option.
- Written from the spec only. The settings file, pid file, `--fake` and `--docker` modes (fake = scripted provider, no Docker, for CI and trials), the default agent "Assistant" created at first start, and treating an unreaped zombie as stopped are new decisions. Not done: HR agent (a plain default agent stands in), autostart, restart, logs, provider removal listing the agents that use it, a second isolated stack prefix.

## Claude sign-in: paste-the-token fallback (automapal-backend-dev)
- Basis: lead's request after review of ce9112a (the real output of `claude setup-token` is unverified); docs/spec 09 section 1 (sign-in is the provider's own interactive login, token stored as a mode-600 file, never in the vault). When no token is recognised in the tool's output, or the tool fails, the owner is asked to paste it (hidden input); it must be 20 to 2000 visible characters without spaces. `provider signin claude --paste` skips the tool.
- Files: `packages/server/src/adapters/claude-provider.ts`, `packages/server/src/cli/{ops,orcie}.ts`, tests in `claude-provider.test.ts` and `ops.test.ts`.

## F6: queued turns in the agent service (automapal-backend-dev)
- Basis: QA review of f5e1dd1 (F6) as recorded by automapal-lead; docs/spec 01 section 3 (messages arriving during a turn wait for the next turn; turns are never lost). The agent service now queues turns beyond its running limit (default 4) in arrival order, answers busy (429) only when 64 are already waiting, and drops a queued turn whose caller left without leaking a slot.
- Files: `packages/agent/src/service.ts`, `packages/agent/test/tools.test.ts`.
- `./orcie` entry point (automapal-backend-dev): D33 and docs/spec 09 section 1 (setup, up, down, status). File: `orcie` (bash bootstrap: checks Node, installs and builds for setup and up, then runs `packages/server/dist/cli/orcie.js`; `signin` runs `signin.js`), `packages/server/test/orcie-wrapper.test.ts`. User-facing hints in the CLI now say `./orcie ...`.
- Agent roles and per-agent resources (automapal-backend-dev): D33 (HR agent, dedicated resources, 1 CPU and 2 GB default) and docs/spec 02 sections 3 and 4. Files: `packages/server/src/domain/resources.ts` (pure bounds), `agents.ts`, `adapters/sqlite-store.ts` (role, cpus, memory_mb columns with a migration), `adapters/http/server.ts` (`hrProviderId`, `hostResources`), `domain/agent-containers.ts` (`useLimits`), contract `AgentView.role` and `.resources`; tests in `packages/server/test/resources.test.ts`. Written from D33 and the spec only.

## Container ownership by label (D34)
- Author: automapal-commander, 2026-12-03.
- Basis: ARCHITECTURE.md D34 and qa-security's finding in the project room (a name prefix can match another product's containers; `--memory-swap` missing at run time).
- Files: `packages/server/src/adapters/docker-runtime.ts`, `packages/server/src/cli/ops.ts` (`down`, `status`), with tests in `packages/server/test/{docker-runtime,ops}.test.ts`. Written from D34 only.
## D34 tests: containers are ours only by label (automapal-qa-security)
- Basis: docs/ARCHITECTURE.md D34 and the Docker runtime's existing scripted-CLI tests; spec 02.4 and 09.
- Files: `packages/server/test/d34-label.test.ts` (static label coverage, scripted-CLI behaviour, `down`/`status` output; self-enabling once the label constant exists, `ORCIE_D34=1` forces them on), `packages/e2e/tests/decoy.spec.ts` (real-Docker decoy, skipped where unlabeled `orcie-*` containers exist), `packages/e2e/tests/containers.spec.ts` (now selects by label).
- Written from the decision text and the runtime's public interface only; test names and the decoy procedure are new decisions.
- HR hiring tools (automapal-backend-dev): D33 and docs/spec 02 section 3 (HR may only hire and create rooms, on the owner's request) and scenario 31. Files: `packages/server/src/domain/hiring.ts`, `ToolContext.ownerOnly` set by `domain/conversation-router.ts`, `hire_agent` and `create_room` in `domain/agent-tools.ts` and `packages/agent/src/{tools,claude}.ts`; tests in `packages/server/test/hiring.test.ts`.
- Hiring caps (automapal-backend-dev): docs/spec 02 section 3 (a total cap, default 40, and 10 hires per hour, configurable). Files: `checkHireCaps` in `packages/server/src/domain/hiring.ts`, `agents.created_at` in `adapters/sqlite-store.ts`, the 429 on `POST /api/agents`; tests in `test/hiring.test.ts` and `test/server.e2e.test.ts`.
- Scenario 31 end-to-end test (automapal-qa-security): written from docs/spec scenario 31, 02 section 3 (hiring caps) and D33 (HR gate), black box over HTTP with the fake provider's scripted tool calls. Files: `packages/e2e/tests/scenario31.spec.ts`; `packages/e2e/playwright.config.ts` starts the test server with `ORCIE_HR=1`. Covers a hire in HR's own DM, refusal in a room, refusal when relayed by another agent, refusal for a non-HR agent, the per-turn cap (3) and the hourly web cap (429, then recovery). The total cap (409) stays in the server unit tests because this suite shares one database and has no delete route.
- Restart test (automapal-qa-security): written from docs/spec 02 (state survives restarts), 03.2 (notes reach a new session), 09 (up, down) and scenario 27, black box. Files: `packages/e2e/tests/restart.spec.ts` (replaces the to-do in `l1.spec.ts`). Part 1 runs `./orcie setup --fake`, `down`, `up` on a temporary data folder and free port. Part 2 restarts a server with test controls to check the provider session resume and a saved note.
- Web UI server events (automapal-backend-dev): docs/design/web-ui.md section 8 and docs/spec 01.9 (Stop). Typing on/off around each turn, agent status and `lastReplyAt` with the `agent` event, `POST /api/agents/:id/stop`, and `memberIds` and `lastPreview` on conversations (`previewOf` in `packages/contract/src/conversations.ts`). Files: `packages/server/src/domain/{conversation-router,scheduler}.ts`, `adapters/sqlite-store.ts`, `adapters/http/server.ts`; tests in `packages/server/test/{routing,server.e2e}.test.ts`.
- Activity events (automapal-backend-dev): docs/design/web-ui.md sections 6 and 8.3. The summary allow-list (one argument field per platform tool, name only for everything else) is a new decision. Files: `packages/server/src/domain/activity.ts`, the activity items in `domain/conversation-router.ts`, `ActivityItem`, `ActivityUpdate` and `OWNER_ONLY_EVENT_TYPES` in `packages/contract/src/events.ts`; tests in `packages/server/test/routing.test.ts`.
- Sign-ins that survive restarts (automapal-backend-dev): docs/spec 04 section 1 (hashed session records, at most ten, 14 days idle and 30 days in all) and the lead's request that `./orcie down` and `up` keep the owner signed in. Files: `packages/server/src/adapters/sqlite-web-sessions.ts`, its use and the cookie's `Max-Age` in `adapters/http/server.ts`; tests in `packages/server/test/server.e2e.test.ts`.
- Live-only stream state, viewer filter, Stop closes the turn (automapal-backend-dev): docs/design/web-ui.md sections 8 and 9, the lead's and QA's requirements in #automapal (live state out of the replay log, one server-side filter on live and replay, Stop kills the provider process). Files: `publishEvent` in `packages/server/src/adapters/sqlite-store.ts`, `packages/server/src/domain/stream-filter.ts` and its use in `adapters/http/server.ts`, the `signal` on `runTurn` in `ports.ts`, `adapters/claude-provider.ts` and `domain/conversation-router.ts`; tests in `test/stream-filter.test.ts`, `test/server.e2e.test.ts`, `test/claude-provider.test.ts`.
- Live-state and Stop tests (automapal-qa-security): written from docs/design/web-ui.md §8 and §9 and spec 01.9, black box over HTTP and the event stream. File: `packages/e2e/tests/live.spec.ts` (typing and agent status around a turn, Stop with its refusals and nothing posted, activity summaries without message or remembered text, and live state kept out of replay).
- No echo agent in a real setup, retired not deleted (automapal-backend-dev): D33 (HR is the only starting agent) and docs/spec 02.4 (history is kept; only the owner deletes conversations), as the lead directed. Files: the `retired` column and seeding in `packages/server/src/adapters/sqlite-store.ts`, member queries in `adapters/sqlite-delivery.ts`, `seedEcho` in `adapters/http/server.ts`; tests in `test/server.e2e.test.ts`.
- Web UI acceptance tests (automapal-qa-security): written from docs/design/web-ui.md §9, black box in a browser. File: `packages/e2e/tests/ui-live.spec.ts` (Working…, live row and Stop at 1280 and 390 px with no horizontal scroll and no console or CSP errors; Stop posts nothing; unread row, badge, title and New divider agree).
- Agent profiles (automapal-backend-dev): docs/spec 02.3 (role, description, instructions written into the agent's instructions) and the lead's and QA's rules in #automapal (limits 60/200/4000, PATCH owner-only, framed without authority, HR sets a profile only when hiring, a fresh session after an edit). The frame wording and neutralisation are new. Files: `packages/server/src/domain/profile.ts`, `parseUpdateAgent` in `domain/agents.ts`, profile columns in `adapters/sqlite-store.ts`, `profile_hash` in `adapters/sqlite-sessions.ts`, the router, `PATCH /api/agents/:id` in `adapters/http/server.ts`, `AgentProfile` in `packages/contract/src/agents.ts`, `--append-system-prompt` in `packages/agent/src/claude.ts` and `service.ts`, the `profile` argument of `hire_agent` in `packages/agent/src/tools.ts`; tests in `packages/server/test/{profile,routing,server.e2e,providers}.test.ts` and `packages/agent/test/agent.test.ts`.
- Agent profile tests (automapal-qa-security): written from docs/spec 02.3 and the lead's profile rules, black box over HTTP with recorded turns. File: `packages/e2e/tests/profile.spec.ts` (forged speaker lines stay inside the frame and out of the turn prompt; PATCH guards, closed body and per-field limits with `profile_too_long`; an edit starts a fresh session while an unchanged profile resumes; HR sets a profile only when hiring). Browser: `packages/e2e/tests/profile-ui.spec.ts` (counters in characters, limits block Create and Save, markup stays text, only changed fields sent, a server refusal marks the named field, 390 px).
- Release package check (automapal-qa-security): written from the lead's release rule (every package: no test controls or fake provider by default, no data, tokens or credentials, passes the content scan) and D16. Files: `tools/check-release-package.sh` and its call in `scripts/release-brew.sh`, which now also waits for the whole ci run, not per-job check runs.
- Agent web access, B1 (automapal-backend-dev): docs/design/agent-browser.md B1 and spec 04.5 (taint). Files: `web` on agents (`packages/contract/src/agents.ts`, `adapters/sqlite-store.ts`, `domain/agents.ts`, `domain/hiring.ts`, `adapters/http/server.ts`), the mid-turn taint and web activity rows in `domain/conversation-router.ts` and `domain/activity.ts`, the host check in `adapters/claude-provider.ts`, scripted web reads in `adapters/fake-provider.ts`, the web tools allow/deny switch and host-only tool lines in `packages/agent/src/{claude,service,tools}.ts`; tests in `packages/server/test/{routing,server.e2e,claude-provider}.test.ts` and `packages/agent/test/agent.test.ts`.
- Web access off by default (automapal-backend-dev): the lead's decision in #automapal (fail closed, spec 00.4.3; no egress filtering, spec 00 §6). Files: the `web_on` column in `packages/server/src/adapters/sqlite-store.ts`, the HR refusal in `domain/hiring.ts`, `docs/design/agent-browser.md` B1; tests in `packages/server/test/{routing,server.e2e}.test.ts`.
