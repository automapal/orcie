# Provenance: doctor-route

Author: automapal-backend-dev

- 2026-12-13, `automapal-backend-dev`: `GET /api/doctor` for the owner's Doctor panel (frontend-dev's `fe/doctor-ui`). Written for this repo, building on the CLI's own `orcie doctor` (`packages/server/src/cli/fleet.ts`).
  - `packages/contract/src/doctor.ts`: `DoctorCheck` moves to the contract with a stable `id`, an optional `action` (`providers` | `restart-agents`) and `agentIds` (only with `restart-agents`); `DoctorBody`. Route `GET /api/doctor`, owner (`routes.ts`).
  - `packages/server/src/domain/doctor.ts`: the checks the running server can see: AI providers (none signed in, or agents whose provider is signed out), Agents (containers whose last start or restart failed, with their ids), Browser sandbox (D58(d) browser kept off), Disk (free space for the data folder), Server log (over 200 MB). No path, host name, address or port in the words. Set-up, server and build rows stay CLI-only.
  - `packages/server/src/domain/start-tracking.ts`: wraps the server's `AgentContainers` so every `ensure` and `recreate` records whether it worked; a later success, a halt or a lay-off clears it.
  - `server.ts`: the route, answered from a 10 s cache so refreshes don't keep asking the disk.
  - Tests: `packages/server/test/ops/doctor-route.test.ts` (check rules, tracking, owner shape without paths or port, restart button appears and clears, member and signed-out refused). Mutation: dropping `failed.add` in the tracker fails two tests.
  - Not in this commit: the CLI still has its own local `DoctorCheck` type; moving it onto the contract one is a follow-up.
