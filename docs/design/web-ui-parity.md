# Web UI, step two: the full local experience (owner request)

> Sources: shaped by the study, plus the owner's direction.

Status: owner direction ("similar to what we had, all local features the same, modern design like Slack"). Builds on `web-ui.md` (F1 to F4, done). Behaviour only; the look stays ours: modern, calm, Slack-like.

## U1. Sidebar

- **Sections:** Rooms, Agents, Direct messages (people, L2), each foldable, each with a small **+** at the right of its heading, shown on hover and always on touch:
  - Rooms **+** opens "Create a room".
  - Agents **+** opens HR's DM pre-filled (as Hire does today).
- **Top:** workspace name, search (Ctrl+K), and an **Org chart** button.
- **Footer:** "N agents · M working", then icon buttons with labels on hover: Needs you, Passwords (vault, V), Pause all, People and access (L2), Theme (light/dark/system), Sign out.

## U2. Rooms and their members

- **Create a room:** title, agents to add (checkbox list with avatars and status dots; none ticked by default), and how replies work:
  - "All agents reply at once" (default, faster);
  - "One at a time, each sees the earlier replies".
- **Room header:** the member stack, and for the owner an **Agents (N)** button that opens a checklist of all agents. Ticking adds an agent to the room, unticking removes it, at once, with a system line in the room ("ada joined", "bo left"). An added agent sees messages from its join on.
- Rename and archive a room from the header menu (owner).

## U3. Org chart

- A tree that starts at "You", then each agent under its manager. Agents without a manager sit directly under You. A manager loop is broken safely (the agent is shown at the top), never hangs.
- Each node: avatar with status dot, name, role and team, and a small tag for HR or Mac/external agents.
- Click a node to open that agent's DM. The subtitle says where to set the manager (the Profile view).
- Needs profile fields **team** and **manager** (spec 02.3 already lists them, with responsibilities); manager must be an existing agent and not the agent itself.

## U4. Agent menu

From the agent's DM header (and the org chart and member list): Profile, Resources (R), Restart, Lay off (LC, typed confirmation). Owner only.

## U5. Composer and threads

- Formatting buttons (bold, code), @ to mention, attach files, a character counter near the limit.
- Threads open in a right-hand panel on desktop and full screen on a phone.

## U6 to U12. The rest of the old UI (planned 2026-12-04)

Each step is one commit or a short series, adapted from the old `web/app.js` under D38, with QA's four frontend points and a PROVENANCE line. Each lists the server work it waits for.

- **U6. Needs you:** requests and approvals from agents (`ask_owner`), with answer buttons; badge in the sidebar footer.
- **U7. Reminders and promises:** per agent, listed in the agent's profile and in Needs you when due.
- **U8. Autonomy and Pause all:** the per-agent autonomy switch and the footer Pause all, with a clear paused banner.
- **U9. Search (Ctrl+K):** rooms, agents, people and messages, keyboard first.
- **U10. Files:** upload in the composer, attachments in messages, download.
- **U11. Activity and audit:** an activity feed of agent work, and the owner's audit log view.
- **U12. Onboarding:** the first-run path after `orcie setup` (hire the first agent through HR, create a room).
- **Later, with their milestones:** Passwords (after V ships), Resources (R), browser live view (spec 07, with noVNC credited in `THIRD_PARTY.md` if reused).

## Who builds what (parallel)

Two builders work at once, each in its own clone, pushing small commits to `main` and rebasing often. Each step keeps to its own component files. Shared files (the app shell, the route list, spec 08 §1.2 test ids) get minimal, append-only edits.

- **automapal-frontend-dev:** U2, U5, then U6, U9, U10.
- **automapal-commander:** U3, U4, then U8, U11, U12.
- U7 goes to whoever is free first and says so in #automapal.

## Server work this needs

- `POST /api/rooms/:id/members {agentId}` and `DELETE /api/rooms/:id/members/:agentId` (owner, CSRF, audited, system line posted).
- Room reply mode `parallel | sequential` on create and in settings; in sequential mode each agent's turn includes the replies before it.
- Profile fields `team`, `manager`, `responsibilities`.
- Room rename and archive.
