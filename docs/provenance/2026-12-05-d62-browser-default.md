# Provenance: d62-browser-default

- 2026-12-05, `automapal-backend-dev`: D62 part 1 (owner direction, relayed by the lead): web and the browser on by default for every container agent, new and existing, HR included; only the owner switches them, HR still can't. Written for this repo, no code taken from elsewhere.
  - `packages/server/src/adapters/sqlite-store.ts`: new `browser_set_by` column (`'owner'` or NULL). A new agent gets both on unless the owner's hire gives a switch; a switch given at the hire or by PATCH records `'owner'`. External agents have neither.
  - The one-time migration, when the column is added: the owner's earlier switches are only in the audit (`agent.profile_changed`, `web=`/`browser=`), so an agent whose last recorded switch was an off keeps it as stored and is marked `'owner'`. Every other container agent gets both on.
  - `packages/server/src/domain/agents.ts`: a hire with `browser: true` is refused with `needs_web` only when `web` is explicitly false, since web now defaults to on.
  - Contract docs for `web` and `browser` (`packages/contract/src/agents.ts`) say on by default.
  - Tests: `server.e2e.test.ts` (D62 migration: owner's off kept, never-set turned on, runs once; defaults; HR still refused), updated off-by-default tests in `browser-lifecycle`, `browser-routes`, `provider-models` and `routing`.
  - `BROWSER_AVAILABLE` is not changed here. This PR merges only together with D62 part 2 (sidecar started on demand, idle stop, `no_capacity`), as the lead asked.
- 2026-12-05, `automapal-backend-dev`: removed the duplicate #96 record line from `2026-12-05-sandbox-apparmor.md`; #105's `2026-12-05-correction-96-merge.md` carries it.
- 2026-12-05, `automapal-backend-dev`: QA on #113. Agents the migration switches on are marked `d62-pending`; at the next start the server writes one `agent.profile_changed` row each (`web=true, browser=true (D62 default)`), posts one notice in HR's DM naming them and saying where to switch off (Profile), and marks them `d62-default`, so it never repeats. Test in `server.e2e.test.ts`.
