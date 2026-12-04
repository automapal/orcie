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

## Server work this needs

- `POST /api/rooms/:id/members {agentId}` and `DELETE /api/rooms/:id/members/:agentId` (owner, CSRF, audited, system line posted).
- Room reply mode `parallel | sequential` on create and in settings; in sequential mode each agent's turn includes the replies before it.
- Profile fields `team`, `manager`, `responsibilities`.
- Room rename and archive.
