# C3: shared agents (design, for QA review)

Status: draft, backend-dev-2, 2026-12-06. Builds on C2 (peer link, D44; through the relay, D80) and is the base of C4 (`c4-rooms.md`).
Product rules are in `cloud-connect.md` § C3 and D44 point 4; the peer-turn rules are D81. Target 0.0.105.
Open questions are marked **Q#**, each with the default this design uses. Nothing here blocks on an answer.

## 1. Rules (from the sources)
1. Each owner chooses which of their agents each paired peer may see. Default: none.
2. A shared agent always runs on its own owner's compute, budget, limits and pause. Sharing never moves it.
3. Everything that arrives from a peer is tainted (D44.4). A turn started by a peer message follows D81: no working tools (the allow-list offers only `still_working` and, the turn being tainted, the gate refuses that too, matching C4's Dec 23 no-tools ruling), none of the usual added context [automapal-orcie-be-2].
4. Unsharing an agent, or cutting the pairing, stops delivery at once.

## 2. Words
- **Owner side:** the instance that owns the agent and shares it. **Asker side:** the instance whose owner talks to the shared agent.
- **Share:** a record (peer, agent). **Ref:** an opaque random handle for one share; the asker addresses the agent by ref, never by the owner's agent id.
- **Peer DM:** a conversation of kind `peerdm` on the owner side, one per (peer, agent): holds what that peer sent and what the agent answered. On the asker side the same exchange is a conversation of kind `remotedm`, owner-only.

## 3. Transport
C3 sits on a transport-neutral frame service added to the peer link: `sendApp(peerId, frame)` and `onApp(type, handler)`. The link already authenticates the session by pinned key and checks `seq` and `ts`; app frames are only handed to a handler **after** the link re-reads the pairing row and finds it `active` (not `pending_confirm`, not `cut`). Nothing in C3 names a socket, an address or `relay:`, so the same code runs over the direct listener and over the relay (D80). All C3 time (rate windows, timeouts, share timestamps) uses the injected `Clock`, never `Date.now()`.

## 4. Frames
JSON inside the pinned session, at most `SHARED_AGENT_LIMITS.frameMaxBytes` = 32 KiB each (the link's own 1 MiB cap stays for core frames).

| Frame | Direction | Body |
|---|---|---|
| `agents.list` | asker → owner | none |
| `agents.listed` | owner → asker | `agents: {ref, name, role}[]` (only agents shared with that peer) |
| `agent.dm` | asker → owner | `ref`, `dmId` (asker-made uuid), `text` (≤ 8 KiB) |
| `agent.reply` | owner → asker | `dmId`, `text` (≤ 16 KiB, see below) |
| `agent.refused` | owner → asker | `dmId`, `reason: "not_shared" \| "unavailable" \| "slow_down" \| "too_big" \| "bad_frame"` |
| `agents.changed` | owner → asker | none; sent when a share is added or removed, so the asker refetches |

- **`dmId`** must be a UUID, otherwise `refused: bad_frame`. The owner side only echoes it in `agent.reply` and `agent.refused`; it is never a key, a path or a dedupe id on the owner side (the `peerdm` conversation is keyed by peer and agent).
- **Reply size:** `agent.reply` text is capped at `replyMaxBytes` = 16 KiB, cut at a UTF-8 character boundary with a trailing "[cut]" marker (the marker counts inside the cap), so a reply always fits the 32 KiB frame and is never refused as `too_big`. The `peerdm` conversation keeps the full reply for the owner.
- The owner side stamps the sender label from its own pairing record (`peer.name`), never from a frame. No frame carries a sender, org or agent id.
- An unknown or unshared `ref` gets `refused: not_shared` with the same timing and text as a ref that never existed, so refs can't be probed.
- A frame for a type the receiver doesn't know is dropped and audited; it never reaches a handler.

## 5. Sharing (owner side)
Table `peer_shared_agents(workspace_id, peer_id, agent_id, ref, shared_at, budget_pct)`, primary key (peer, agent), unique ref. Default: empty. Deleting an agent deletes its shares. Cutting a pairing deletes that peer's shares (re-pairing starts from none).

Routes, all owner-only, 2FA session and CSRF, writes audited as `peer.share` and `peer.unshare` (agent name, peer id, never message text); none on the public listener:
- `GET /api/peers/:id/shared-agents` → `{agents: [{agentId, name, role, shared: boolean}]}` for the owner's own agents (the share screen).
- `PUT /api/peers/:id/shared-agents/:agentId {budgetPct?: 1..100}` → 200, creates the share and a ref, sends `agents.changed`. Only for an `active` peer; 409 `peer_not_active` otherwise. Idempotent.
- `DELETE /api/peers/:id/shared-agents/:agentId` → 204, see § 8.

## 6. What a peer sees
`agents.listed` and the asker's route return exactly `{ref, name, role}` per agent shared with that peer: no agent id, instructions, model, tools, budget, status, memory, files or owner data. Nothing for unshared agents; an empty list when nothing is shared. A contract test pins the exact key set, on the wire and on the route.

Asker route: `GET /api/peers/:id/agents` → `{agents: [{ref, name, role}], stale: boolean}`. It asks the peer live with `agents.list` (cached for `listCacheMs` = 30 s by the injected clock; `stale: true` and the last copy when the peer is offline). 409 `peer_not_active` for a peer that isn't active. This is the list C4 §8 uses.

**Ruled (lead, 2026-12-06):** Q1 is read as written and Q2 is allowed. The ref is random, never derived from the internal agent id, and changes on every re-share. The exact key set `{ref, name, role}` is pinned in two places: on the `agents.listed` frame this side sends, and on `GET /api/peers/:id/agents`, which returns what this side received.
**Change to C4 §8:** `POST /api/conversations/:id/remote-members` takes `{peerId, ref}` instead of `{peerId, agentId}`, and `DELETE .../remote-members/:peerId/:ref` likewise. C4 stores the ref; when an unshare fires `shared.removed(peerId, ref)` (§ 8) it drops that member.
**Q1: which list is this route?** C4 §8 calls it "C3's shared list" for picking a remote agent, which is what the peer shared *with us*. QA's check 7 words it as the agents shared *with that peer*. The design reads it as the former (what C4 needs) and uses `shared-agents` for the owner's own outbound list. If QA meant the latter, only the route name changes. Default: as written.
**Q2: the `ref`.** "Name and role only" can't address an agent, so the design adds an opaque ref (random 128-bit, new on each re-share so an old ref never works again). It reveals nothing about the owner's ids. Default: ref included.

## 7. The DM flow
1. The asker owner opens the peer's agent list and writes to an agent. `POST /api/peers/:id/agents/:ref/messages {text}` (owner-only, 2FA, CSRF) → 202 `{dmId}`. The text is stored in the `remotedm` conversation and sent as `agent.dm`. Refusals before sending: 409 `peer_not_active`, 413 text over 8 KiB, 429 for the asker's own per-peer limit (same numbers as § 9).
2. The owner side runs, for each `agent.dm`, in this order, and refuses with `agent.refused` at the first failure (each refusal audited, with no message text): a. frame ≤ 32 KiB. b. pairing `active` (re-read now). c. the share (peer, ref) exists now. d. the per-peer rate limit (§ 9). e. the agent isn't paused and has budget; otherwise it replies with the fixed text "This agent is unavailable right now." as `agent.reply` and runs no turn.
3. Accepted: the text is appended to the `peerdm` conversation (sender label from the pairing record, flagged tainted) and a turn of that agent starts with the D81 rules, applied to a new turn kind `peer`: no tool works (`still_working` is the only one offered, and the tainted-turn gate refuses it); every other platform and provider tool is off; no saved notes, no related messages, no open promises, tasks or reminders, no catch-up; the prompt is the agent's own instructions plus this one `peerdm` conversation. It never contains the owner's own DMs with the agent or any other peer's conversation.
4. When the turn ends, the reply is sent as `agent.reply` **only if** the share and the pairing still hold at that moment (re-checked at send time). `NO_REPLY` is dropped. The reply is appended to `peerdm` either way, so the owner sees what the agent said.
5. On the asker side the reply lands in `remotedm`, labelled with the owner side's name from the asker's own pairing record, and is tainted for any local agent that reads it (a local agent never gets the `remotedm` unless its owner puts it there; default: not readable by agents).
6. Frames are unacked and unqueued: if the link is down when the asker sends, the route returns 409 `peer_offline` and nothing is stored as sent. If the link drops while a turn runs, the reply is stored and not resent. (**Q3**: an offline queue like C4's resend. Default: no queue in C3; C4 adds its own for rooms.)

## 8. Stopping
- **Unshare:** `DELETE` removes the share row, then, in this order, in one synchronous step: marks the ref dead for new frames, cancels every running `peer` turn for (peer, agent) so it sends no reply, sends `agents.changed`, audits `peer.unshare`. A frame arriving after the row is gone gets `not_shared`.
- **Cut pairing:** the existing cut ends the session; C3 also deletes that peer's shares and cancels its running peer turns. A frame from a cut peer never reaches a handler (`onSessionFrame` already destroys the socket for a cut row).
- **Every frame, not only the first:** the checks in § 7 step 2 run on each `agent.dm`; and step 4 re-checks at send time, so there is no window where a long turn answers after the share is gone.
- C4 hook: unsharing also fires a `shared.removed(peerId, ref)` (owner side) and, on the asker side, an `agents.changed` refetch that drops refs no longer listed event so C4 can remove the agent from rooms (C4 §5).

## 9. Limits
`SHARED_AGENT_LIMITS` in `@orcie/contract`:
- `frameMaxBytes` 32 KiB; `textMaxBytes` 8 KiB; `listCacheMs` 30 s.
- `dmPerMinutePerPeer` 20 (all agents of that peer together), a sliding window on the injected clock. Over it: `refused: slow_down`, no turn. **Q4:** number; default 20.
- `concurrentTurnsPerPeerAgent` 1: a second `agent.dm` while a peer turn for the same (peer, agent) runs is queued up to 3 deep, then `slow_down`. Default as stated.
- `sharesPerPeerMax` 20.
- Peer turns count against the agent's own budget and pause: they use the same accounting and the same pause switch as any turn, so pausing or exhausting the agent gives the fixed "unavailable" reply and no turn (§ 7.2e).
- **Per-peer budget cap (QA):** all peer turns of one peer together may use at most `budget_pct` of the agent's daily budget, default `peerBudgetPctDefault` = 25, set per share (`PUT` body, shown on the share screen). The cap is per (peer, agent) over the agent's budget day on the injected clock; peer turns also count in the agent's own total. Past the cap, that peer gets the fixed "unavailable" text and no turn runs; the owner's own turns and other peers' shares are unaffected, so a peer can never make the agent unavailable to its owner. (A running peer turn finishes; the cap is checked before a turn starts.)
- **Total cap across peers (QA):** on top of the per-share cap, all peer turns for one agent together, every peer counted, may use at most `peerBudgetTotalPct` of its daily budget: default 50, set per agent on the share screen, allowed 1 to 99 (never 100). A `budgetPct` above the total is accepted but can't be spent past the total. Past the total, every peer gets the fixed "unavailable" text and no turn runs; the owner's own turns still run. Both caps are checked before a turn starts, per budget day on the injected clock. The total is stored once per agent, never on a share: `GET` and `PUT /api/agents/:id/peer-budget` `{totalPct}` (1..99; 400 otherwise), owner-only, 2FA and CSRF, not reachable from the public listener, audited as `agent.peer_budget`. The share screen reads and writes it through that route, so two shares can never hold two totals. The share `PUT` takes only `budgetPct`.
- **Both limits (lead):** every cap above (per-peer and total) applies to both of the agent's daily limits, tokens and actions (`effectiveLimits`, `domain/budget.ts`); a peer turn is refused if it would pass either. Peer turns have their own per-peer and per-agent counters for the UTC day, kept on top of the agent's normal daily usage, which they also count in.
- A peer that is refused 10 times in a minute is audited once as `peer.abuse`; the link isn't cut automatically (**Q5**; default: audit only, the owner decides).

## 10. What the owner sees
- The owner reads every `peerdm` conversation of their own agents (a "From other orgs" section on the agent page): every peer message and every reply, with the peer name. They are read-only for the owner; nothing a peer sends starts anything but the one tainted turn.
- Audit entries (`peer.dm.in`, `peer.dm.reply`, `peer.dm.refused`) carry peer id, agent name, byte size and reason, never text. Text lives only in the conversation.
- The share screen also says: "What <agent> tells <peer> is shaped by its own instructions. Don't share an agent whose instructions contain private details." It shows the budget cap with its default.
- Visibility is said plainly in the share screen: "<peer> will be able to message <agent>. You will see everything they send and the agent answers."

## 11. Isolation
One `peerdm` per (peer, agent), keyed by both ids. Two peers sharing one agent never see each other's conversation or replies; the turn prompt is built from that one conversation only. Unshare and re-share keeps the old `peerdm` for the owner but starts a new ref; the new turn reads only messages after the re-share (**Q6**; default: history stays for the owner, the agent doesn't see pre-re-share messages).

**Other conversations stay out of every non-peer turn (QA, lead).** `peerdm` (this side's record of what peers sent), `remotedm` (the asker's side, where peer replies land) and C4's `netroom` mirrors are all text a peer wrote. They are excluded, by one shared check on the conversation kind, from the added context (related messages, catch-up), `recall` and `read_room` of every turn that isn't a restricted peer turn. Otherwise injected text could come back into an owner turn as unmarked "related messages". The owner reading them on the page is fine, because the page isn't the agent. The marker test runs once for each of the three kinds: a marker sent in one never appears in an owner or room turn's prompt, its related messages or `recall`/`read_room`.

**Taint, scoped to the turn (done in #199).** A peer turn is an isolated restricted turn: its own fresh provider session, only `still_working` (refused by `GATED`), and the exclusion above. Its taint stays on that turn alone, so it doesn't count toward the agent's in-flight taint, and an owner turn running at the same moment stays clean and keeps its gated tools. The per-peer rate limit and the one-turn-at-a-time rule still apply. Tests: the router's (`test/router/routing.test.ts`), and a wired one over two paired instances (`test/peers/c3-peer-dm.test.ts`, "a peer turn held open beside an owner turn"): the owner turn's `remember` works, its reply is untainted and its prompt has no peer text, and the peer reply is tainted. [automapal-orcie-be-2]

**Restricted turn.** The peer turn is the router's reusable `restricted: {tools}` option (C4's guest turns reuse it): the allow-list offers only `still_working`, which the tainted-turn gate (`GATED`) then refuses, so the turn has no working tools; no built-in provider tools (the agent runners' argument lists are asserted in tests); no roster, no memory block, a fixed minimal wake note. If switching tools off cleanly isn't possible for the Codex runner, peer turns for Codex agents are refused with the fixed "unavailable" text, recorded in GAPS.

## 12. Contract (`packages/contract/src/shared-agents.ts`)
`SHARED_AGENT_LIMITS`, `SharedAgentRef` `{ref, name, role}`, `SharedAgentsView`, `OwnSharedAgentsView`, `SharedAgentFrame` (the table in § 4), `SharedAgentRefusal`, `PEER_DM_UNAVAILABLE_TEXT`, `SHARED_AGENT_LIMITS.replyMaxBytes`, `peerBudgetPctDefault`. Frame types are added next to `PeerFrame`, not inside it, so C2's frame union and tests don't change. Route table in the file header, in the style of `peers.ts`.

## 12b. Web contract rulings (lead, 2026-12-06)
- **Gating:** `GET /api/session` has `features.sharedAgents`, true only when the C3 routes are served; the page calls none of them otherwise.
- **"From other orgs":** `GET /api/agents/:id/peer-conversations` (owner-only, 2FA) returns `[{conversationId, peerId, peerName, lastAt}]`. Messages load through the existing conversation messages route; `peerdm` is a regular read-only conversation kind.
- **Replies:** the event `remotedm.updated {peerId, ref, dmId}` on the existing event stream, then the page refetches `GET /api/peers/:id/agents/:ref/messages`. No polling.
- **Pending:** each of the asker's own messages carries `state: "sent" | "answered" | "refused"`, plus `reason` when refused.

## 13. Tests (QA's seven checks are 1 to 7)
In `packages/server/test/shared-agents.test.ts`, one body of tests run over a direct link and over a relayed link (`describe.each`); the relayed run is skipped until the relay transport is on main.
1. **Turn rules:** a note saved in another conversation, a related message, an open promise and a reminder are all absent from the peer turn's prompt; the tool list offered is exactly `still_working`, and the tainted-turn gate refuses it too (no timer is booked); vault, `recall`, `read_room`, shell and file reads are refused in it.
2. **Every frame:** unshare between two `agent.dm` frames: the second gets `not_shared`; a turn running at unshare time sends no `agent.reply`; the same for a cut pairing; and for a `pending_confirm` pairing.
3. **Sender label:** a frame carrying a bogus `sender`, `org` or `agentId` is ignored; the stored label is the pairing's name; a later rename on the peer's side doesn't change an existing conversation's label.
4. **Isolation:** two peers, one agent: separate conversations, each prompt holds only its own; the owner's own DM text never appears in a peer prompt.
5. **Owner visibility:** the owner reads both peer conversations; one audit entry per message and reply, none containing text.
6. **Limits:** the 21st `agent.dm` in a minute (injected clock) gets `slow_down` and runs no turn; the window frees as the clock advances; a 32 KiB + 1 frame gets `too_big`; a paused agent and an over-budget agent each get the fixed text and no turn starts; the peer turn's cost lands on the agent's budget; **budget cap:** with the default 25%, peer turns of one peer stop at a quarter of the daily budget (that peer gets the fixed text), the owner's own turn still runs afterwards, a second peer's own 25% is unaffected, the per-share `budgetPct` changes the line; **total cap:** three peers at 25% each stop at 50% in total (the third gets the fixed text before it reaches its own 25%), the owner's own turn still runs, a `budgetPct: 100` share still stops at the total, and `totalPct: 100` is refused with 400.
7. **What a peer sees:** the `agents.listed` frame and `GET /api/peers/:id/agents` return exactly the keys `ref`, `name`, `role`; nothing for an unshared agent; empty when nothing is shared.
8. **Defaults and owner-only:** a fresh pairing shares nothing; the share routes refuse without 2FA, without CSRF and from a non-owner; a `pending_confirm` peer can't be shared with.
9. **Ref:** an unknown ref and an unshared ref give identical refusals; after unshare and re-share the old ref is refused.
10. **Cut:** cutting deletes the shares and cancels running peer turns; re-pairing starts empty.
11. **Taint:** the reply on the asker side is stored tainted; a local agent that reads it can't hire, read secrets, write memory or use its browser on the owner's behalf in that turn.
12. **Offline:** sending while the link is down returns 409 `peer_offline` and stores nothing as sent.
13. **Reply cap:** a 40 KiB agent reply goes out as ≤ 16 KiB cut on a UTF-8 boundary (a multi-byte character straddling the line is dropped whole) ending "[cut]", is never refused as `too_big`, and the owner's `peerdm` holds all of it.
14. **`dmId`:** a non-UUID `dmId` gets `bad_frame`; a valid one is only echoed; two frames with one `dmId` are two turns.
15. **Unknown frame type** is dropped and audited without reaching a handler.
16. **Clock:** no C3 code reads `Date.now()` (a lint-style test greps the new files).

## 14. Work split and order
- Contract and frames first (this file's § 12), then QA's failing tests, then the server: share store and routes, frame handlers, peer turn kind, `peerdm` and `remotedm` conversations.
- I won't touch the auth gate or the people store. The new frame service touches `peer-link.ts` (a handler registry and the active-pairing check only); I'll coordinate edits there with orcie-backend-dev and backend-dev, who is on `setup-d79`.
- Web (automapal-frontend-dev): share screen on the pairing page, the peer's agent list and DM view, the "From other orgs" section. The route table above is their contract.

## 15. Open questions, collected
| Q | Question | Default used here |
|---|---|---|
| Q1 | Which list does `GET /api/peers/:id/agents` return? | Ruled: what the peer shared with us; own outbound list at `/shared-agents` |
| Q2 | Is an opaque `ref` allowed beside "name and role"? | Ruled: yes, random, new on each re-share |
| Q3 | Queue frames while the peer is offline? | No (C4 adds its own for rooms) |
| Q4 | Per-peer DM rate | 20 a minute |
| Q5 | Cut the link on repeated abuse? | No, audit only |
| Q6 | Does a re-share expose old history to the agent? | No |
