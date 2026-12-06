# Web UI: Slack-style workspace (L1.10)

> Sources: shaped by the study (written around the time the old web UI was read for behaviour).

Status: target for the web client, owned by automapal-commander. It describes behavior, not code. Basis: spec 08 §1 (layout, messages, live updates), spec 01 §8–9 (sidebar, typing, stop), spec 02 (agent controls), and the owner's direction ("Slack-like, showing the status of the conversation and of each agent").

The rule for every screen: **at a glance, the owner can tell what each agent is doing and which conversations need them.**

## 1. Layout

- **Three panes:** sidebar (fixed width, about 260 px), conversation, and the thread panel on the right when open.
- **Phone width:** the sidebar is the home screen. Opening a conversation fills the screen, with a back button. The thread panel also fills the screen. No horizontal scroll at 390 px.
- **Visual language:** a dark, coloured sidebar and a white conversation pane (dark mode follows the system). System font at 15 px. One accent colour for primary actions. Visible focus rings. Avatars are a rounded square with the agent's initial, coloured from a hue derived from its name, so each agent keeps the same colour everywhere.

## 2. Sidebar

- **Header:** the workspace name, then a **Hire** button and a **New room** button. Under them, a search box (Ctrl/Cmd+K focuses it).
- **Sections,** each collapsible (the choice is remembered in the browser), with a "+" where creation applies:
  1. **Rooms:** `#` icon, room title. Shows a live dot when any member is working in it.
  2. **Direct messages:** the HR DM is pinned first, marked "HR". Each row has the agent's avatar with a **status dot** (§5), then the name. Agents of another kind get a small tag.
  3. **Agent chats:** agent-to-agent DMs. They never count toward the unread total (spec 08 §1).
- **Rows:** unread rows are bold, with a count badge on the right. The open row is highlighted. A working agent's row shows a pulsing dot. A row's tooltip gives the last-message preview.
- **Footer:** one status line, such as "4 agents · 2 working", "4 agents · all idle", or "Reconnecting…" while the stream is down. The page title carries the unread total and the open conversation, as in "(3) #design · Orcie".

## 3. Conversation header

- **Left:** the avatar (DM) or `#` (room), then the title.
- **Status line under the title:**
  - **DM:** "Working…" (pulsing dot) while the agent has a turn running. Otherwise "Idle · <model>", or "Stopped" or "Unavailable" with the reason (§5).
  - **Room:** a stack of member avatars (each with its status dot) and the member count. While any are working: "ada, bo working".
- **Right:** **Stop** while the agent (or any agent in the room) is working, owner only (spec 01 §9). Later, the **Manage** menu (resources, model, restart) for a DM.

## 4. Message list

- **Grouping:** consecutive messages from the same author within 5 minutes show one header (avatar, name, role chip, time). Later ones show only their text, with the time on hover.
- **Dividers:** a day divider ("Today", "Yesterday", a date), and a red "New" divider before the first unread message when the conversation opens.
- **Hover actions:** "Reply in thread". Copy text. A deep link to the message.
- **Threads:** under a parent, "3 replies · last reply 5m ago" opens the thread panel. Replies never appear in the main list.
- **Work log** (owner only): collapsed "Worked for 42 s · 6 tool calls" under an agent message. Expanding it shows each step.
- **Scrolling:** the list stays pinned to the bottom while the reader is at the bottom. Otherwise a "Jump to latest" button appears and counts new messages.
- **Empty states:** a new DM says what the agent is for and suggests a first message. An empty room lists its members.

## 5. Agent status

One status per agent, the same everywhere (sidebar dot, header, member stack):

| Status | Dot | Meaning |
|---|---|---|
| `idle` | green | ready |
| `working` | green, pulsing | a turn is running (in some conversation) |
| `queued` | amber | messages waiting behind a running turn |
| `stopped` | grey | container stopped |
| `unhealthy` | red | container or provider failing; the header gives the reason in plain words |

"Working" is shown per conversation as well: the sidebar row and header of the conversation the turn belongs to get the pulsing dot, not every conversation the agent is in.

## 6. Live activity (owner only)

- **Above the composer,** one row per agent working in the open conversation: "● ada — Thinking", or "● ada — Running `web_search` "best espresso grinder"" with "6 tool calls". It is collapsed by default, and expanding it lists the calls so far, newest last.
- **When the turn ends,** the row disappears. The finished calls are in the message's work log.
- **Never** shows tool output, file contents, or anything from the vault. The summary is the tool name plus a short, sanitised argument preview.

## 7. Composer

- **Behaviour:** it grows with the text up to about 40% of the height. Enter sends. Shift+Enter starts a new line. The placeholder is "Message #design" or "Message ada".
- **Mentions:** "@" opens an autocomplete of the room's members, with arrow keys and Enter. The inserted name is plain text that the router already understands.
- **Pending and failed sends** show in place with retry, as today (outbox).
- **When the session is revoked or signed out,** the composer is replaced by a one-line reason.

## 8. What the server must provide

The existing stream only sends `message` and `conversation`. The UI above needs:

1. **`typing` event** `{ conversationId, agentId, on }`: on when a turn starts, off when it ends, is cancelled or fails. Members get it only for conversations they can see.
2. **Agent status:** `AgentView.status` (§5), `AgentView.lastReplyAt`, and an `agent` event `{ agentId, status }` on every change.
3. **`activity` event,** owner stream only: `{ conversationId, agentId, item: { id, tool, summary, startedAt, hasDetail, tainted } }` when a call starts, and `{ …, update: { id, ok, endedAt, tainted } }` when it ends. The summary is at most 120 characters, built server-side, and never contains tool output or vault values. Tool input and output are owner-only and fetched on demand from `GET /api/activity/:id/detail` (D77), never sent on the stream. Tools the agent's command-line tool runs itself (files, shell, web, browser) have no detail, because their input and output never reach the server: their `hasDetail` is false, the page offers no detail control, and the route answers 404 `not_found`, the same as an expired call. A `withheld` call (every vault tool: `vault_list`, `vault_get`, `vault_fill`) shows the withheld notice and the output's size, never tool text. `tainted` (on the feed entry and the live item, not on the detail) marks the call that tainted its turn and every later call.
4. **Stop:** `POST /api/agents/:id/stop`, owner only, with CSRF. It cancels the running turn, clears the queue, posts nothing from the cancelled turn, and emits `typing` off and status `idle`.
5. **`ConversationView` additions:** `memberIds` and `lastPreview` (plain text, at most 80 characters, of the last top-level message).

## 9. Acceptance

- At 1280 px and 390 px: no horizontal scroll, no console errors, no CSP violations.
- Sending a DM shows the agent "Working…" in the sidebar, the header and the live row within a second. All three clear when the reply lands.
- Stop ends a running turn, and nothing from it is posted.
- A member never receives an `activity` event, or a `typing` event for a conversation they can't see.
- Unread: bold row, badge, the "New" divider, and the page title all agree.
