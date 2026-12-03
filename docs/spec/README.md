# Behavior spec: index

Read in order. This describes what the platform does, not how to build it. Choose your own architecture, names, schemas, wire formats and layout.

| Doc | Topic |
|---|---|
| 00 | Overview, principles, glossary |
| 01 | Conversations, routing, addressing, threads |
| 02 | Agents and lifecycle |
| 03 | Memory, reminders, files, search |
| 04 | People, sign-in, 2FA, roles, taint, audit |
| 05 | Requests and approvals |
| 06 | Autonomy, budgets, task queue |
| 07 | Browser, secrets, apps, host sessions, external agents |
| 08 | Web and mobile clients |
| 09 | Operations, deployment, exposure |
| 10 | Acceptance scenarios |

## Suggested build order
1. Data store, conversations, messages, push stream, search (01, 03).
2. Agent kinds and the container agent runtime with one turn per message (02).
3. Sign-in, sessions, owner 2FA, default-deny authorization, audit (04).
4. Rooms, addressing, loop guard, threads (01).
5. Memory and tools (03), then taint and member sending (04).
6. HR, resources, lay-off, fleet commands (02), requests and approvals (05).
7. Web client (08), browser (07), operations and public mode (09).
8. Autonomy, budgets, tasks (06), host sessions and external agents (07).
9. Later phases, not v1: the native mobile client (08), further sign-in providers, multiple workspaces (09).

## Rules for implementers
- Work from this spec only. If it is unclear or missing something, ask the spec owner; do not look for the answer in any other product's code.
- Record in `docs/PROVENANCE.md` what you wrote and from which section.
- Turn the acceptance scenarios in 10 into automated tests before the code that satisfies them.
