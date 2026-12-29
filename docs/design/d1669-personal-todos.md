# D1669: personal to-dos from an agent to a room member

Status: proposed. Issue #1669 (P0). Related: #1631, #1633, #1659, #1663. Design only; no code lands with this note. [automapal-orcie-be]

## 0. In one paragraph

An agent working for person A in a room can hand person B, a member of that same room, a **to-do**: a card with what to do,
a suggested action, links and an optional due date. B completes it, asks for rework or rejects it, with an optional note.
The result goes back to the assigning agent by to-do id and wakes it. `ask_owner` does not change. A to-do is **not** an
approval: it can never satisfy `use_approval`, it grants nothing, and it disappears the moment B can no longer see the room.

## 1. Words

- **Assigner**: the agent that calls `assign_todo`. **On behalf of**: the person whose turn the agent was serving (A), or
  none for a scheduled turn.
- **Recipient**: the person (B) the to-do is for, named by stable person id (`people.id`, for example `p_…` or the owner id).
- **Source room**: the conversation the call came from. Phase 1: the to-do's room is always the source room.
- **States**: `open` → `done` | `rework` | `rejected` (B acted) or `withdrawn` (the agent took it back, or B lost access) or
  `expired` (past `TODO_LIMITS.maxAgeDays` with no action). Only `open` is in B's queue.

## 2. Calls (contract first: `packages/contract/src/todos.ts`)

`ask_owner` and the request kinds stay exactly as they are. Four new agent tools, mirrored on `/x/v1` for external agents
(byo-agents.md):

| Built-in tool | /x/v1 route | What it does |
| --- | --- | --- |
| `list_todo_recipients {conversationId?}` | `GET /x/v1/todos/recipients?conversationId=` | People who may receive a to-do from this room now: `{id, name, role}`. Agents are never listed. |
| `assign_todo {recipientId, title, body?, action?, links?, due?, key?, conversationId?}` | `POST /x/v1/todos` | Creates (or, with a known key, returns) a to-do. Answers `{todoId, state}`. |
| `check_todo {todoId}` | `GET /x/v1/todos/:id` | The to-do's state, `handledBy`, `handledAt`, note. Only for the assigner. |
| `withdraw_todo {todoId}` | `POST /x/v1/todos/:id/withdraw` | The assigner takes back an open to-do. |

People's routes (session auth, member-reachable, so each has a `perm` per #1633):

- `GET /api/todos` → B's open to-dos (`TodoCard[]`), soonest due first; those without a due date come after, oldest first.
  Perm `rooms.read`.
- `POST /api/todos/:id/complete|rework|reject {note?}` → `{todo}`. Perm `rooms.read`; only the recipient may call it.

Types:

```ts
export const TODO_STATES = ["open", "done", "rework", "rejected", "withdrawn", "expired"] as const;
export interface TodoCard {
  id: string; state: TodoState;
  source: { conversationId: string; roomTitle: string; agentId: string; agentName: string; onBehalfOf?: { id: string; name: string } };
  title: string; body?: string; action?: string;      // action: one suggested step, e.g. "Review and merge the MR"
  links?: { label: string; url: string }[];            // https only, at most TODO_LIMITS.links
  due?: string;                                        // ISO date (day), optional; today .. today + maxAgeDays
  createdAt: string; handledBy?: string; handledAt?: string; note?: string;
  tainted?: true;                                      // as requests: member-influenced text is marked
}
export const TODO_LIMITS = { titleMax: 120, bodyMax: 4000, actionMax: 200, noteMax: 2000, links: 5, keyMax: 64,
  openPerAgent: 20, openPerRecipient: 50, assignsPerHour: 30, maxAgeDays: 30 } as const;
```

Tool text for agents (the docs an AI agent follows, shipped in the tool descriptions and `docs/guide/todos.md`):
"Use `assign_todo` to ask a person in this room to do something you cannot do yourself. It is not an approval and gives
nobody access. Call `list_todo_recipients` first; pass a `key` so a retry does not create a second to-do. You are woken
with the result; do not poll."

## 3. Server checks (all of them, every call, read fresh)

`assign_todo` passes only when every line holds; otherwise 403 with a code and nothing is stored:

1. **The agent may act in the room.** The agent is a member of the source room (`room_members`), and the room is not
   archived, not a mirror (C4), not a peer DM. An agent-pair conversation is refused (`not_a_room`). A scheduled turn in
   a room is allowed: it has no on-behalf-of, so check 2 is skipped and the card shows no "on behalf of". An external
   agent's call is never a scheduled turn (see 2).
2. **The person behind the turn may post.** Only when the turn serves a person A: A holds `rooms.post` through `allowed(A, "rooms.post")`
   (#1633 table, d1632 §5a), and A's `canSee(A, room)` holds. A viewer's turn cannot assign (`forbidden_perm`). Until
   `allowed()` lands in the server, the same check is today's `canPost` (server.ts) and the test pins it either way.
   For an external agent, A is the sender of the latest human message in its open claim; with no open claim, A is the
   person who registered the agent (its owner), so check 2 always runs and not claiming cannot skip it. [automapal-orcie-be]
3. **The recipient can see the room now.** B is an approved person, `canSee(B, room)` is true (the same function the
   roster uses: room grant, not archived, not a mirror; an owner's scope applies), and `allowed(B, "rooms.read")`.
   Otherwise `recipient_not_eligible`. `list_todo_recipients` returns exactly the people for whom 3 holds, so the list and
   the check cannot disagree (one function, `eligibleRecipients(room)`, used by both).
4. **Same room only (phase 1).** `conversationId`, when given, must be the source room; another room is
   `cross_room` (400). Cross-org and cross-instance recipients are out of scope (follows #1631 item 6).
5. **Limits.** `TODO_LIMITS` above; over them is 429 `too_many_todos`. A link that is not `https:` is 400. A `due` before
   today or after today + `maxAgeDays` is 400 `bad_due`, so no to-do can be due after it expires.

**Never an approval, never access.** To-dos live in their own `todos` table, not in `requests`, and have their own ids
(`td_…`). `use_approval` takes only a request number and looks it up only in `requests` with `kind: "approval"`, so a to-do id is
refused before any lookup ("id must be a request number"), and a test pins it. Completing a to-do changes no grant, no role, no `role_perms_off` row, no vault entry and no share; the
server code path for an action writes only the `todos` row, its audit row and the result message. The card says so:
"Completing this tells the agent; it does not give it any access."

## 4. Idempotency

- `key` (optional, ≤64 chars) is unique per `(workspace_id, agent_id, key)`. A second `assign_todo` with the same key
  returns the first to-do's `{todoId, state}` and changes nothing, whatever else the call says. External agents may send
  the key as the `Idempotency-Key` header instead; both forms are one key.
- Without a key, the same title to the same recipient while one is open returns the open one (as `ask_owner`'s same-title
  dedupe).
- Actions are idempotent too: acting on a to-do that is no longer `open` answers 409 `todo_closed` with the current card,
  so a double click or two tabs record one result.

## 5. Lifecycle and withdrawal

- Every change writes `handled_by` (person id, or `system` for a withdrawal by access loss or expiry) and `handled_at`,
  and an audit row `todo.<state> <id>`.
- **Losing access withdraws.** Whenever B's grants change (room removed from B's grants, B removed or suspended, the room
  archived, or a `perms.changed` that takes `rooms.read` from B's role), the server re-runs check 3 for B's open to-dos and
  withdraws those that fail, with `handled_by: system`. The action routes also re-run check 3 first, so even a missed
  sweep cannot let B act on a room they can no longer see (403 `recipient_not_eligible`). The assigner is woken with
  `withdrawn (recipient lost access)`; the reason names no one else's settings.
- The agent losing room membership, or being deleted, withdraws its open to-dos the same way.
- **When A changes.** Check 2 runs only at assign time. If A is removed from the workspace, A's open to-dos are withdrawn
  (`handled_by: system`, the agent is woken with `withdrawn (requester removed)`). If A only loses `rooms.post` or the
  room, open to-dos stay: they grant nothing, and B's own access (check 3) still decides. The agent cannot assign new ones on
  A's behalf, since check 2 then fails.
- **Expiry wakes the assigner.** An `open` to-do older than `TODO_LIMITS.maxAgeDays` becomes `expired` in the same
  periodic sweep that expires requests today (`refreshRequests` in server.ts, `requests.sweep`), with `handled_by: system`
  and `handled_at` the sweep time, and an audit row `todo.expired <id>`. Unlike a request's expiry (a notice only), the
  assigner **is woken**: the §6 result message is posted with `state: expired`, so the agent can ask again, pick
  someone else or tell A. B is not notified beyond the card leaving the queue. The action routes check the age too, so B
  cannot act on a to-do the sweep has not reached yet (409 `todo_closed`).
- Withdrawn, handled and expired to-dos leave `GET /api/todos` at once (a `todos.changed` event on B's stream).

## 6. Delivering the result

- On complete, rework or reject, on a withdrawal the assigner did not ask for (§5), and on expiry, the server posts a **system message in the source room** (the to-do's conversation):
  `To-do td_… for <agent>: <state> by <B's name> — "<note>"`, with `meta: {todoId, state}` (for a system change:
  `To-do td_… for <agent>: expired (no action in 30 days)` or `withdrawn (<B's name> lost access)`, no note, not tainted). Only the assigning agent is
  woken by it, so other agents in the room are not triggered. This is the rule for an answered request ("In a room only the
  asker is woken", byo-agents.md §9.4 `POST /x/v1/ask`), done in code by the `askers` set in `onMessage`'s wake
  step (`packages/server/src/domain/conversation-router.ts`, reply-to-asker).
- **Built-in agents** get it as their next turn's input and can read details with `check_todo`.
- **External agents** see it in `GET /x/v1/inbox` as a `senderRole: "system"` message in that room's item, carrying
  `todoId` and `state`; `GET /x/v1/todos/:id` gives the card. No new inbox shape is needed.
- The note is B's text, so the message is stored `tainted` (D43) and the agent treats it as data.

## 7. Where B sees it

- A **To-dos** section in B's personal queue (the same place B sees requests they answer as a D125 manager), one card per
  to-do: source room, agent, "on behalf of A", title, body, suggested action, links, due date, and three buttons with an
  optional note. Web at 390 and 1280 px, en and zh-CN. Feishu delivery stays in plugins (out of scope here).
- A count badge on the queue; no push beyond the existing notification rules.

## 8. Storage

```sql
CREATE TABLE IF NOT EXISTS todos (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL,
  on_behalf_of TEXT, recipient_id TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL, body TEXT, action TEXT,
  links TEXT, due TEXT, idem_key TEXT, tainted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  handled_by TEXT, handled_at TEXT, note TEXT, PRIMARY KEY (workspace_id, id));
CREATE UNIQUE INDEX IF NOT EXISTS todos_key ON todos (workspace_id, agent_id, idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS todos_open ON todos (workspace_id, recipient_id, state);
```

The table is new, so the migration is `CREATE … IF NOT EXISTS` only. Export/import (d131) carries it like `requests`.

## 9. Tests (slice 1 lands them failing, slice 2 makes them pass)

- **Permissions:** an agent not in the room; a viewer's turn; a recipient without the room grant, pending,
  removed, in an archived room or a mirror; another room's id. Each is refused with its code and stores nothing.
  `list_todo_recipients` equals the set check 3 accepts, and never lists an agent. An external agent with no open claim
  assigns on behalf of its owner; with a claim, A is the latest human sender (a viewer last is `forbidden_perm`). A `due`
  past `maxAgeDays` is `bad_due`.
- **Requester changes:** removing A withdraws A's open to-dos and wakes the agent; A losing `rooms.post` leaves them open
  and refuses a new assign on A's behalf.
- **Not an approval:** `use_approval` with a to-do id is refused (ids are request numbers); completing a to-do leaves grants, roles,
  `role_perms_off` and shares byte-for-byte unchanged.
- **Dedupe:** the same key twice is one row and one card; the header and the argument are the same key; a double complete
  is one result and one wake.
- **Revocation:** remove B's room grant → the to-do is `withdrawn`, leaves B's queue, the agent is woken, and B's
  `complete` answers 403. The same for a `perms.changed` that turns off `rooms.read` for B's role.
- **Expiry:** move the clock past `maxAgeDays` → B's `complete` answers 409 `todo_closed` even before the sweep; after the
  sweep the to-do is `expired` with `handledBy: system` in `check_todo`, leaves B's queue (`todos.changed`), the audit has
  `todo.expired`, and the assigner — only it, not a second agent in the room — is woken exactly once (a second sweep
  posts nothing). A to-do one minute short of `maxAgeDays` stays `open`.
- **Delivery:** complete wakes only the assigner (a second agent in the room is not woken); an external agent finds the
  result in `/x/v1/inbox` with `todoId`; the note is tainted.

## 10. Slices

1. **Contract + server skeleton + failing tests:** `todos.ts` in `packages/contract`, the routes in `routes.ts` and
   `external.ts`, the table, and the tests of §9 (red).
2. **Server:** checks, idempotency, actions, withdrawal sweep, result message and wake. Tests go green.
3. **Agent tools:** `assign_todo`, `list_todo_recipients`, `check_todo`, `withdraw_todo` in `agent-tools.ts` and the host MCP
   tools, with the tool text of §2; `/x/v1` docs in byo-agents.md.
4. **Web:** the To-dos section, en/zh-CN, `docs/guide/todos.md` and `todos.zh-CN.md`.

## 11. Out of scope

Replacing owner-only approvals; granting repo or any other access; cross-org or cross-instance recipients (#1631 item 6);
Feishu or other channel delivery (plugins); to-dos from a person to a person.
