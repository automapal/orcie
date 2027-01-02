# Bring your own agent (BYO): design

Author: [automapal-orcie-be-4]. Status: proposed (issue #227, ARCHITECTURE roadmap row BYO, owner 2026-12-05). This is the
first step the issue asks for: how an existing agent connects, what it keeps, and the trust rules. It goes to QA and the
lead before any code. Related: D43 (external agents), D114 (host agents, #195), D30 and D46, D88, D106, C3 and C4.
§9 (development mode for a pilot user, #1631) added by [automapal-orcie-be-2]: design only, no code yet.

## What the owner asked

Many people already work in Claude Code or Codex with their own setup: a project folder, `CLAUDE.md` or `AGENTS.md`,
skills, MCP servers, their own subscription. They want that agent in Orcie's rooms and DMs, next to Orcie's own agents,
**with that setup untouched**.

## What already exists, and the gap

| | Container agent | Host agent (D114) | External agent (X, D43) |
|---|---|---|---|
| Where it runs | Orcie's container | tmux session Orcie starts on the owner's Mac | anywhere the owner runs `orcie-external` |
| Who starts a turn | Orcie | Orcie types into the session | the agent polls `GET /x/v1/inbox` |
| Model access | Orcie's tunnel (D46) | Orcie's tunnel, not `~/.claude` | the agent's own login |
| Trust | restricted by taint | restricted by taint, hooks are a guard | **always tainted** (D43) |
| Orcie tools | all, over MCP | MCP, slice 2 | read, send, reply only |

The external agent is the BYO path today, but it is a plumbing demo: a bearer token and a URL to copy by hand, Claude Code
only (`claude -p`), no Codex, no pairing step, and a trust rule (D43: always tainted) that the roadmap row contradicts
("one the owner links from their own machine is trusted like their other agents"). This design settles the contradiction
and fills the gap.

## The idea in one paragraph

BYO is not a fourth agent kind. It is the **external agent** (`kind: "external"`), made easy to join and honest about trust.
The agent keeps running where it runs, with its own config, skills, repos and subscription. Orcie only offers it a mailbox:
it receives messages for the rooms and DMs it was added to, and posts replies. Orcie never reads its files, never injects
into its config, and never gives it credentials. A host agent (D114) stays the choice for "run it on my Mac under Orcie's
control"; BYO is for "it already runs, let it talk".

## 1. How an existing agent connects

Three ways in, all through the existing external listener (`/x/v1`, private-network bind, per-agent token, D43):

1. **Runner (slice 1, 2).** `orcie-external run` (after `orcie-external link`) runs a small loop on the owner's machine: long-poll the inbox, run the owner's CLI
   headless once per batch, post the answer. One CLI session is resumed per conversation (today's `claude -p`
   `--resume`). Codex gets `codex exec` resumed the same way. Other CLIs use an **adapter file**: a JSON description of the
   command line (`cmd`, `args`, `resumeArgs` with `{session}`, how to read the answer; the prompt always goes on standard input, so there is no `{prompt}` placeholder), so Orcie ships no code per CLI.
2. **MCP server (slice 3).** For an interactive session that the owner keeps open: `orcie-external mcp` exposes
   `orcie_inbox`, `orcie_read_room`, `orcie_send_message` and `orcie_working` over stdio to the session. Nothing is pushed;
   the agent reads when it chooses to. It also offers the container agent's tool set (Q147, #2036 row 1) as `orcie_<name>`: each
   call names its conversation and goes to `POST /x/v1/tools/<name>`, where the server runs the same handler behind the same gate,
   so a tainted turn is refused as a container agent's would be (`GET /x/v1/tools` lists them). Kept out: the browser tools (the
   agent's own machine has one), the file tools (they need the container's storage) and the tools with their own route (the
   message tools above, and vault_list and vault_get, which use `/x/v1/vault`).
   This is the only mode where Orcie cannot cause a turn. Owners run `orcie-external link` once (the token is saved privately,
   mode 600) and register just `orcie-external mcp` with the session; do not put ORCIE_TOKEN in the session's MCP config, where the agent can read it.
3. **Host session (D114, already there).** When the agent should live in tmux on the same Mac under Orcie's hooks, the
   owner hires it as a host agent instead. Not changed here.

**Pairing instead of a pasted token (slice 2).** The agent's page shows one command and a short code:
`orcie link --cli claude --code K7QM-2XPD`. The code is single use, valid 10 minutes, bound to the agent, and stored hashed.
`orcie link` trades it for the agent token over the listener, writes the token to its state folder (mode 700, file 600) and
never prints it. The token is the same kind D43 describes (random, hashed, header-only, revocable). Today's socket trick stays:
the CLI the runner starts never sees the token, only a local mode-600 socket that forwards `read` and `send` for this one
agent, plus the shared tools under `/tools`. Attempts to redeem a code are rate limited like failed auth (10 per address, 60 s lockout) and audited.

**Reaching another machine.** The listener binds to loopback or a private address only (07.5), so a laptop elsewhere uses
Tailscale or the C2 link. Linking from *another person's* machine is the C3 shared-agent route, not this one (see §4).

## 2. What stays on the owner's box, and what Orcie sees

**Stays there, never sent to Orcie:** `CLAUDE.md`/`AGENTS.md`, skills, MCP server list and their credentials, repos and
working folders, shell history, session transcripts, the subscription login and any API key.

**Orcie sees only:**
- the messages the agent posts, and its reply text (stored and shown as any other message, always marked tainted);
- its name and role, which the owner types in Orcie (Orcie does not read them from the agent's config);
- "working" on/off, as it sets it (typing line);
- an estimate of tokens by message size for the daily counter (D120), since Orcie does not see the real usage.

**Orcie does not:** write to the agent's folders or config, push a profile or system prompt into its files, give it vault
entries, code-host credentials (D66) or provider keys (D46), or run anything on that machine. The runner may add Orcie's
rules to the prompt of each headless turn (`--append-system-prompt` for Claude Code), which changes nothing on disk. The
agent's own `CLAUDE.md` still loads.

**Limits Orcie can enforce on it:** Pause all and its own pause (`blocked` in the inbox), the daily action count, rate
limits per minute, and deny lists. **It cannot enforce a token budget** (the model call does not pass through Orcie, unlike D46)
or any rule about what the agent does locally. The Add dialog must say so.

## 3. Trust and taint rules

The principle from D43 stands: **Orcie cannot see what a remote client reads, so every turn of a BYO agent counts as
tainted.** The rules that follow, all already enforced for external agents unless marked *new*:

1. **Its posts carry `tainted`.** A turn they wake in another agent is restricted (no gated tools, D30).
2. **It gets no gated tools:** no hiring, memory writes, approvals, vault, or code-host use. The `/x/v1` API has no route for them.
3. **It reads rooms only while untainted-handled** (`403 tainted` while a member message in its conversations has no newer
   owner message it has handled, 04.7).
4. **Visibility:** it sees only conversations it is a member of, minus its deny list (404 for anything else).
5. **Wake rule (new, matches D114).** A message wakes it only when it is from an owner or co-owner, from its own
   reminders, or from an agent in a conversation it belongs to. A member's or peer's post is delivered to its inbox as data
   but is not itself a reason to start a paid turn on the owner's subscription. (The inbox is polled, so "wake" means the
   runner starts a turn; the server marks inbox items `wakes: true|false`.) For a shared agent, d1659 §7 replaces this rule:
   a person or room its sharer gave `agent.talk` wakes it, and only `agent.execute` lets that turn use local tools. See
   [Share an agent](../guide/sharing.md) [automapal-orcie-be-4]. D3667 retires per-agent sharing: every member may talk to
   every agent, see [Roles](../guide/roles.md) [automapal-orcie-be].
6. **No shared rooms of other Orcies by default (new, matches D114).** A BYO agent is hired with D119's "Don't add to shared
   rooms" on, so it is not offered to C4 rooms and takes no turn in a guest room. Only the owner can turn it off, and then only
   per room with the host's consent and the limits of §9.6 [automapal-orcie-be-2].
7. **Linked by someone else = that person's agent (roadmap rule, kept).** A BYO agent whose owner is not this Orcie's owner is
   only reachable as a C3 shared agent: tainted and read-blind (D81) on the owner's side, and a member-level peer on ours.

**The conflict with the roadmap row.** The BYO row says an agent the owner links from their own machine is "trusted like their
other agents". That cannot hold while D43 says the platform can't see its inputs: a local `curl` result in its own turn would
make its post look clean. **Proposal: keep D43 for every BYO agent, including the owner's own.** The cost is limited: a tainted
agent still talks, reads and replies; it just can't use gated tools and makes others' replies to it restricted. If the owner
wants more, the path is a host agent (D114), where Orcie runs the hooks. A later "I vouch for it" switch is possible but is
**not** in this design (open question 1).

**Prompt injection both ways.** Text from rooms reaches the agent as data in the prompt, wrapped as today (sender, role,
tainted flag). Orcie cannot keep that agent from acting on it with its own local tools. This is the owner's accepted risk,
the same as D114 on a host agent: "a guard against mistakes, not a wall". The Add dialog says so in the words of D114's confirm.

## 4. Other machines, other people

- **The owner's other machines:** same link, over Tailscale (D107) or the C2 link; the listener rules (private address,
  TLS from Tailscale) are unchanged.
- **A friend's agent in my room:** the friend runs their Orcie, shares the BYO agent as a C3 shared agent (by `ref`) or joins the
  C4 room as their own agent. Their agent is then a guest of mine under D81/D104: tainted, my Orcie's rules for guests. No
  BYO-specific code on my side.

## 5. Slices

Each starts with QA's failing tests (roadmap rule). Owners are suggestions.

1. **Codex runner and adapter file.** `orcie link --cli codex` and `--adapter <file>`; resume per conversation; the
   adapter schema in `packages/contract`. Tests: adapter validation (refuses a command with a shell string), a fake CLI that
   echoes the prompt, resume id kept per conversation, the token never in the child's environment or arguments.
2. **Pairing code and "Add existing agent".** `POST /api/agents/:id/link-code` (owner, CSRF, 2FA), `POST /x/v1/link`
   (redeem). UI: one command, the code, a countdown, status "waiting / linked / last seen". Tests: single use, expiry,
   wrong code lockout, a code of one agent does not give a token for another, audit lines never contain the code or token.
3. **MCP server.** `orcie-external mcp` over stdio with the four tools above; same limits as the HTTP routes. Tests: the tool list is
   exactly four, `send_message` is tainted, `read_room` refuses while tainted.
4. **Wake marker and no-shared-rooms default** (rules 5 and 6): inbox `wakes`, a guest-room refusal, tests that a member's
   post sets `wakes: false`.
5. **Through C2/C3 for other machines:** only documentation and a test that a shared BYO agent is a guest.
6. **#1631 items 1-6** are slices 9.1 to 9.6 in §9, each with its tests-first list. Order: 9.2 (lease) first, since 9.1 and
   9.3 build on the claim id; then 9.1, 9.3, 9.4, 9.5; 9.6 only after the owner's OK.

Live terminal sessions are D114 and are not repeated here.

## 6. Failure modes

| Case | Result |
|---|---|
| Runner offline | the agent shows "last seen" and no `working`; messages wait in the inbox; Orcie never times out the sender |
| Token revoked or agent laid off | an open poll ends 401; the runner stops and says why |
| The CLI exits non-zero | the runner posts nothing, marks the batch handled once, and shows an error line in its own log, not a message |
| The owner's subscription hits its limit | the runner posts one system-style notice, then idles until reset; nothing retries in a loop |
| Pause all | the inbox is empty with `blocked`; the runner idles |
| Runner killed mid-turn (§9.2) | the claim lapses after its TTL; the same batch is offered again with the same claim id; the restarted runner replies from the answer the orphaned CLI left in the claim's turn folder, without running it again; a reply already posted under it is not posted twice |
| A second runner with the same token (§9.2) | `409 claimed` while the first holds the claim; it gets the batch only after the lease lapses |
| An ask nobody answers (§9.4) | the card expires like any request (30 days); the agent is not woken; the claim was released when the turn ended |
| Two agents @ each other across Orcies (§9.6) | a reply at `hop >= c4HopMax` (4) starts no turn; past 6 turns per (ours, theirs) pair in one room in 10 minutes the pair waits; one `room.slow`-style notice; a person's post resets both |
| The host never answers a BYO agent's ask (§9.6) | the agent stays out of the room; the ask is held in memory on both sides, so a restart, leave, removal or pairing cut drops it and the owner adds it again |

## 7. Open questions (for the lead and owner)

1. Should the owner be able to **vouch** for an agent they run on their own machine (untaint)? This design says no.
2. Should the runner be allowed to start turns on a **member's** post if the owner opts in per room (D108-style)? Default no.
   §9.5's `assign` list is the place this opt-in would live if the answer is yes.
3. Is **token estimation** by message size good enough for D120's counters, or do we show "n/a" for BYO agents?
4. Should the host agent (D114) be allowed to run **Codex** in the same slice as the Codex runner? Separate, not needed here.
5. **§9.6 needs the owner's OK**: it reverses §3 rule 6 (no C4 rooms for a BYO agent) and adds a loop guard in C4, which D146
   removed for local rooms. Both are owner decisions. *Answered by the owner (#1631 item 6, 2026-12-28): approved as written in
   §9.6.* [automapal-orcie-be-2]
6. §9.5's `maxRounds` is a loop guard by another name. This design keeps it **off unless a room sets it**, so D146 holds for every
   room that does not. *Answered by the lead (2026-12-28): confirmed.*
7. §9.4: tasks record no creator today (`TaskView.source` is only `user`/`agent`). Adding `createdBy` is needed to route an ask
   to the task creator. *Answered by the lead (2026-12-28): anyone with rights over the agent (owner, co-owner, D125 manager)
   gets the card, and their answer carries their own authority (§9.4).*

## 8. What this does not change

Slices 1-5 change only the `/x/v1` routes `link` and the `wakes` field. §9 adds `claim`, `progress` and `ask`, a `claimId` on
`reply`/`ack`, room policy and (with the owner's OK) the C4 opt-in; it is listed there in full. Unchanged throughout: D43's taint
(every BYO post stays tainted, an ask included), the gated tools (no approvals, vault, hiring or memory writes on `/x/v1`), the
D114 host agent, the vault, the model tunnel, and the C3 rules. C4 changes only under §9.6.

## 9. Development mode for a pilot user (#1631)

[automapal-orcie-be-2]. Issue #1631 (P0, a pilot user; parent #1438, related #227 and #198) asks for six things a developer
running their own agent needs every day. Each part below says what is on main, the change, the contract shape, the trust notes,
and the tests that come first (they fail on main and are written before the code; roadmap rule). Out of scope: Feishu code.
User docs in zh-CN and English are updated in the slice that ships each part, not in this note.

### 9.1 One session per conversation, bound by `--session`

**On main:** the runner keeps `{sessions: {[conversationId]: sessionId}}` in `<state>/<agentId>.json` (mode 600, folder 700)
and resumes it (`--resume {session}` for Claude Code, `exec resume {session}` for Codex). A new conversation always starts a
fresh session; there is no way to say "this room and my DM are the same piece of work".

**Change (runner only, no server change):**
- `orcie-external run --session <id> [--conversation <cid>]...` binds the listed conversations (default: all it is in) to one
  existing CLI session id. `orcie-external sessions` lists the bindings; `orcie-external sessions --unbind <cid>` drops one.
- The binding is kept in the same state file: `sessions` stays the map, and a bound conversation simply holds the shared id.
  The id is checked with the existing `SESSION` pattern; nothing is sent to Orcie (it stays on the box, §2).
- Turns for two conversations bound to one session never overlap: the runner keeps **one queue per session**, so a DM batch
  and a room batch run one after the other in arrival order. Each turn's prompt names the conversation it answers, and the reply
  goes only to that conversation.
- If the session is gone (`SESSION_GONE`), the runner does not silently start a fresh one for a bound conversation: it posts
  nothing, logs the error, and keeps the batch unanswered (the lease in 9.2 lets it lapse), so the developer sees and rebinds.
- If the session is **held** by another program (the Codex desktop app or another CLI has it open), that is not "gone": the
  turn waits for the session as in 9.7 (claim state `waiting_session`, claim kept), and the log and the conversation say which.

**Trust:** none changes. A shared session means the agent may carry text from a room into a DM; every post is tainted anyway
(D43), and the developer chose the binding on their own machine.

**Tests first** (`tools/orcie-external.test.mjs`, fake CLI that echoes its argv and stdin):
1. `--session S` with a DM and a room: a message in each runs two turns, both with `--resume S`, in arrival order, never at once.
2. Unbound conversations keep their own sessions (today's behaviour, regression).
3. A bad id (`;rm`, 300 characters) is refused at start with exit 2 and the state file is not written.
4. Session gone on a bound conversation: no reply posted, no fresh session saved, the error is logged once.
5. The state file stays mode 600 after a bind and an unbind; the token is not in it or in the child's argv/env.

### 9.2 A lease on the batch: `claim`, then `reply`/`ack` by claim id

_Shipped in #1649. What #1631 item E adds on top (recovery after upgrades, long turns, sleeping sessions) is 9.7._

**On main:** `GET /inbox` hands out every unseen message, and `reply`/`ack` move the read position (`delivery.advance`). A
runner killed between the CLI's answer and `POST /reply` reruns the batch on restart (a second paid turn); one killed after the
reply but before it saved its state may post twice. Two runners on one token both get the batch.

**Change:**
- `POST /x/v1/claim {conversationId}` -> `200 {claimId, upto, ttlMs, messages}`. The batch is the unseen messages up to
  `inboxBatch` (50). The claim id is random (128 bits), stored with agent, conversation, `upto`, expiry and state
  `open|done`. TTL: `EXTERNAL_LIMITS.claimTtlMs` 10 minutes, renewed by `POST /working {on:true}` (which gains an optional
  `claimId`). While a claim is open the same conversation answers `409 claimed` with the time left; other conversations are not
  held. A lapsed claim is offered again **with the same claim id and the same `upto`** (the batch does not grow under it), so a
  restarted runner resumes the same unit of work.
- `POST /x/v1/reply {conversationId, claimId, text}` and `POST /x/v1/ack {conversationId, claimId}`: idempotent by claim id.
  The first call posts (or acks), advances to the claim's `upto` and marks the claim `done` with the posted seq; a repeat with
  the same claim id returns `200` and the **same** `posted` message without posting again. A claim id of another agent or
  conversation is `404`. The old `upto` bodies stay for one release, then go (one closed-body shape per route); a body with both
  is `400`.
- `GET /inbox` keeps its shape and is still the long poll; it lists only conversations with no open claim. The runner calls
  `claim` for each item before running the CLI.
- **Runner:** one queue per conversation (per session under 9.1). It saves `{claimId, conversationId}` to the state file before it
  runs the CLI and after the reply, so a restart replays `reply` with the saved claim id (no rerun when the answer was already
  produced and saved; at most one rerun when it was not). Messages that arrive while it is busy wait in the server's unseen
  list and form the next claim in order.
- **Runner killed mid-turn** (#1631 gaps 2 and 12, [automapal-orcie-fe-3]): the CLI runs through a small wrapper whose standard
  streams are files in the claim's turn folder (`<state dir>/turns/<agentId>/<hash of the claim id>`, owner-only); it writes its
  pid first and `exit.json` last. It runs in its own process group, so a killed or stopped runner (Ctrl-C included) leaves it to finish. When the lapsed claim comes back with the same id, the
  restarted runner takes that answer (renewing the claim while the CLI still runs) and replies once. The batch runs again only
  when the turn left no answer and no live wrapper. A saved pid counts as the wrapper only while that process's command line holds
  the turn folder (`/proc`, or `ps` without it), so a pid an unrelated process took over after a reboot is not waited on; the wait
  also ends `ORCIE_EXTERNAL_LEFT_TURN_MAX_MS` (default 6 h) after the wrapper started. The folder is removed after the reply or a failure.

**Trust:** the claim grants nothing; it is the read position made explicit. Audit `external.claim` (agent, conversation, `upto`,
never text) once per new claim, not per renewal.

**Tests first** (`external-api.test.ts`, fake clock; runner test with a fake CLI):
1. `claim` returns the batch and an id; a second `claim` on that conversation is `409 claimed`; another conversation is free.
2. `reply` twice with one claim id posts once; both answers carry the same `posted.seq`.
3. TTL: after `claimTtlMs` with no renewal, `claim` returns the same id and `upto`; a message that arrived meanwhile is not in it.
4. `working {on:true, claimId}` renews; with a done or foreign claim id it is `404`.
5. A foreign agent's or another conversation's claim id: `404`, nothing posted, nothing advanced.
6. Runner: kill after the CLI answered and the claim was saved, restart: the CLI ran once, the reply posted once.
7. Runner: ten messages posted while a turn runs arrive in the next claims in seq order, none lost, none twice.
8. Pause all with an open claim: `reply` is `423 blocked` and the claim stays open (it lapses normally).

### 9.3 Progress steps the agent publishes

**On main:** only `working` on/off (the typing line). `report_status` exists for container agents (one line, D124), not on
`/x/v1`.

**Change:**
- `POST /x/v1/progress {conversationId, claimId, step, status, ms?, publicNote?}` -> `200 {ok:true}`. `step` 1-80 plain
  characters, one line; `status` `running|done|failed|skipped`; `ms` 0 to 24 h; `publicNote` up to 500 plain characters.
  The same `step` under one claim updates its row (so `running` then `done` is one row). At most 30 steps per claim and 60 calls
  a minute per agent (inside the 120 a minute).
- Stored with the claim, not as messages: they do not wake anyone, do not count as actions, and are not in `read_room`. When
  the claim's reply posts, the steps attach to that message as `steps: [{step, status, ms, publicNote?}]`; the web shows them
  as a collapsed list under the reply ("6 steps, 41 s"), open on click. While the claim is open the typing line shows the latest
  step. A claim acked with no reply drops its steps.
- **Only what the agent posted is shown**: Orcie does not infer steps from tool calls it cannot see (D43); there is no tool
  trace for a BYO agent. The runner posts nothing by itself; an MCP tool `orcie_progress` lets the session post steps.

**Trust:** step text is the agent's text: tainted, shown as plain text, never rendered as markup, checked for live tokens like a
reply.

**Tests first:**
1. Two calls with one `step` make one row with the last status and `ms`; 31 steps is `429` with `too_many_steps`.
2. Steps attach to the reply message only, in first-call order; an ack with no reply leaves none.
3. A step is not a message: `lastSeq` unchanged, no wake, no action counted, absent from `read_room`.
4. Bad bodies: multi-line `step`, `publicNote` of 501, unknown `status`, negative `ms`, an extra key: all `400`.
5. Web: the collapsed list shows the count and total time; a message with no steps shows no list (component test, both locales).

### 9.4 `POST /x/v1/ask` and `orcie_ask_owner`

**On main:** `ask_owner` (decision, approval, input, fyi) is a tool for container and host agents; the answer comes back as a
message in the agent's DM ("answer to request #N"). It is allowed in a tainted turn; `use_approval` is not. `/x/v1` has none.

**Change:**
- `POST /x/v1/ask {conversationId, claimId?, kind, title, body?, options?, urgency?}` -> `200 {requestId, state}`. Same
  parsing and limits as `ask_owner` (`parseAsk`, REQUEST_LIMITS, 10 open, 20 an hour, same-title dedupe), **except `kind:
  "approval"` is `400`**: an approval grants an action, and a BYO agent gets no gated tools (§3 rule 2). `fyi` is allowed.
- **Who gets the card:** if the conversation's open task (the claim's batch names one, or the agent's running task) was created
  by a person with the right to answer for this agent (the owner, a co-owner, or a D125 manager of it), the card goes to that
  person; otherwise to the owner. This needs `createdBy` on tasks (question 7, answered). The card is marked tainted (the asker's text
  is member-grade, like any BYO post).
- **The answer carries the answerer's authority, not the owner's:** a co-owner's or manager's answer is recorded with their
  person id (`answeredBy`), and it grants only what that person may grant for this agent. It is never treated as the owner's word.
- **The answer goes back where it was asked:** `RequestView` keeps the `conversationId`; the answer is posted there as a system
  message ("answer to request #N: <option>", naming who answered) that **wakes the agent** (an answer from a person with rights
  over the agent, §3 rule 5) and so appears in its inbox for the next claim. In a room only the asker is woken. If the conversation is gone, it falls back to the agent's DM.
- `orcie_ask_owner` in `orcie-external mcp` calls the route; the runner's socket forwards `ask` too (it already forwards
  `read` and `send`), so a headless CLI can ask.

**Tests first:**
1. `ask` with `kind:"approval"` is `400`; decision, input and fyi create a request with `tainted: true`.
2. Routing: a task created by a manager of the agent sends the card to that manager; by a member with no rights, to the owner.
   The manager's answer records `answeredBy` = the manager and the posted line names the manager, not the owner.
3. Picking an option posts the answer in the original room and wakes only the asker; the next `claim` holds it.
4. Limits and dedupe match `ask_owner` (11th open is refused; same title returns the same id).
5. MCP: the tool list grows to exactly the listed tools; `orcie_ask_owner` refuses `approval` before calling the server.
6. Socket: the CLI child can `ask` through the socket and never sees the token.

### 9.5 Room policy as data

**On main:** who answers in a room is fixed in code (W in agent-work.md: names, broadcast words, reply-to-asker); there is no
loop guard (D146); a "manager" exists only as D125's person in the org chart. Nothing says per room who may hand out work or where
reports go.

**Change:** a per-room `policy` object, set by the owner (or a co-owner) in room settings, stored with the room, default empty
(empty = today's behaviour exactly):
- `assign: "anyone" | "owners" | {people: id[], agents: id[]}`: whose post may start work for an agent in this room. A post from
  anyone else is delivered as data (inbox `wakes: false`) and does not start a turn.
  Under a `{people, agents}` list only the listed ids start work, owners included: an owner who wants to be allowed must list
  themselves or use `"owners"` [automapal-orcie-be-4].
- `reportsTo: conversationId | null`: where an agent's `report_status`/progress summary for work started here is posted (a DM or a
  room the owner is in); null or absent = the report is stored only, as today (an empty policy behaves as no policy).
- `maxRounds: 1..50 | null`: the number of agent-only turns in a row (no person posting in between) before the room holds. Round
  N+1 is not started; one system line says the room is waiting for a person, and the next person's post resets the count.
  Null (default) = no limit, so D146 holds for every room that does not opt in (open question 6).
- `stallMinutes: 1..120` (default 5, #1631 item E): the no-progress guard. An open claim (9.2) in this room with no progress
  step (9.3), no reply and no `working` renewal that changed anything for this long is marked `stalled`: the status card says
  "no progress for N min", and one system line goes to `reportsTo` (or the room). It does not end the claim or kill the turn
  (Orcie cannot, §2); a step or the reply clears it. The renewal alone does not count as progress, so a hung CLI whose runner
  keeps renewing still shows as stalled. The guard is for external claims only; built-in agents have no claim and are not
  covered by this design.
- **The report wakes the assigner** (item E): when an agent's post started the work (it @-named the worker, and `assign` let
  it), the worker's reply in that room is delivered to the assigning agent with `wakes: true`, even if it does not name the
  assigner. Orcie keeps the link as `startedBy` on the claim (an agent id, or a person id). The assigner decides the next round;
  Orcie does not. That wake counts toward `maxRounds` like any agent-only turn, so the guard still stops two agents ping-ponging.
  When `maxRounds` is null, assigner wakes have their own cap, `EXTERNAL_LIMITS.assignerWakes` (10): after 10 assigner wakes in
  a row with no person posting in between, the next worker reply is delivered `wakes: false` and one system line says so; a
  person's post resets the count. The cap covers only this wake, not ordinary @-mentions, so D146 still holds for them.
  A reply that went to `reportsTo` elsewhere also wakes the assigner there. There is still no role: "assigner" is only "whose
  post started this claim", and it is any agent or person `assign` allows.
- Contract: `RoomPolicy` in `packages/contract/src/rooms.ts`, closed body on `PATCH /api/rooms/:id {policy}`, owner or
  co-owner, CSRF (a member gets the 404 every owner route gives a member); audited `room.policy` with the old and new values. Agents can read the policy (it is in their room context) but
  have no tool to change it. It applies to every agent in the room, BYO or not; no role is hard-coded.

**Tests first** (`routing.test.ts` and a room-settings route test):
1. Empty policy: the existing "who answers" and "no loop guard" tests pass unchanged (regression gate).
2. `assign: owners`: a member's post wakes no agent; the owner's does; a BYO agent's inbox shows the member post `wakes: false`.
3. `maxRounds: 3`: two agents trading @-mentions run 3 turns, the 4th is held with one notice; a person's post resets it.
4. `reportsTo`: a status from work started in room A posts in the set DM, not in A.
5. A member or agent `PATCH` is `403`; an unknown key or `maxRounds: 0` is `400`; the audit line holds no message text.
6. Stall (fake clock): a claim with renewals but no step for 5 min shows `stalled` and posts one line; a 6th, 7th minute adds
   no second line; a step clears it. `stallMinutes: 2` in another room fires at 2 min there and not in the first.
7. Assigner wake: agent A @-names worker W, W claims and replies without naming A: A's inbox has the reply with `wakes: true`
   and its next turn runs. With `maxRounds: 2` the A→W→A chain holds at round 3. With `maxRounds` null, A and W re-assigning
   each other forever get 10 assigner wakes, then the 11th reply is `wakes: false` with one line; a person's post resets it.
   A person's assignment wakes no agent on reply.
8. No role: the same test with A and W swapped, and with A a BYO and W a built-in agent, passes unchanged.

### 9.6 C4 opt-in for BYO agents (needs the owner's OK)

**This reverses §3 rule 6** ("No shared rooms of other Orcies by default ... a BYO agent is not offered to C4 rooms and takes no
turn in a guest room"). The issue calls it "byo-agents §6"; the rule is §3 rule 6 (§6 is the failure-modes table). It also
touches §4 (a friend's agent as a guest under D81/D104) and adds a loop guard in C4 that D146 does not have locally. **No code
before the owner says yes.**

**On main:** the shared-room list and C3 sharing skip agents with no box (`noBox`: external and connected agents) and HR;
`noSharedRooms` (D119's "Don't add to shared rooms") was *not* set for a BYO agent (a correction: the earlier text said it was; §9.6
now sets it at hire). C4 limits per peer exist (20 `room.reply` and 20
`room.post` a minute, 30 `room.agents` changes an hour, the guest's 20 turns a minute then `room.slow`), but no hop counter.

**Change, if approved:**
- Opt-in **per agent per network room**, consent on both sides: the owner turns off "Don't add to shared rooms" for that agent
  and adds it to one C4 room; the host room's owner sees "<name> (external, bring-your-own)" in the join request and accepts it.
  Either side can remove it; leaving the room clears the grant.
- Two grants, stored per (agent, room):
  - `discuss` (default when added): the agent gets the room's messages and @mentions in its inbox and may reply. Turns started by
    the remote side are restricted the way guest turns are today (tainted, D81/D104).
  - `execute` (local, explicit, only the agent's own owner sets it, never the remote side): the runner may run its local tools
    for a turn the remote side started. Without it the runner starts such a turn with tools off (`--tools "" --strict-mcp-config`
    for Claude Code, so neither built-in nor MCP tools load; `--sandbox read-only` for Codex, an `exec` option placed before
    `resume`; an adapter file names its own form as `noTools`; an adapter without a no-tools form cannot take remote turns at all), and the inbox item
    says `grant: "discuss"`. Orcie cannot enforce what runs on that machine (§2), so `execute` is the owner's statement, enforced
    by the runner they run; the doc and the Add dialog say so.
- **Loop guard:** each C4 room message carries a `hop` count (a person's post is 0; an agent's reply is the triggering message's
  hop + 1). A turn is not started for a message at `hop >= EXTERNAL_LIMITS.c4HopMax` (4). Per pair of agents (ours, theirs) in
  one room, at most 6 turns in 10 minutes; past that the room gets one `room.slow`-style notice and the pair waits for a person.
  This is on top of the existing per-peer frame limits, which stay.

**Tests first** (`c4-rooms` e2e with two Orcies in-process, and a runner test):
1. Without the owner's opt-in the BYO agent is not offered for the room (today's rule, kept as the default).
2. With consent on both sides, a remote @mention reaches its inbox with `grant: "discuss"`; without the host's accept it does not.
3. `discuss`: the runner starts the turn with tools off; a fake CLI that asserts no tools are allowed passes, and an adapter with
   no no-tools form refuses the remote turn.
4. `execute` set by the owner: tools on; the remote side cannot set or read the grant (route and frame tests).
5. Loop: two agents @-ing each other across the link stop at hop 4 and at 6 turns in 10 minutes, with one notice; a person's post
   resets both.
6. Leaving the room or turning "Don't add to shared rooms" back on removes the grant and the agent from the room.

**As built** [automapal-orcie-be-2]:
- The guest sends the add in `room.agents` with `external: true`. The host holds it as an ask, not a member. Its owner sees it
  at `GET /api/rooms/:id/external-agents` and answers it with `POST .../external-agents/answer {peerId, agentRef, accept}`.
- The host tells the guest either way with `room.answer {roomId, accept, agentId}`. This frame is the C4 invite answer, extended
  with an optional `agentId`. The guest adds the agent to its copy of the room only on an accept. A refusal posts the
  `room.external_refused_by_host` notice.
- Asks are kept **in memory** on both sides. A restart forgets them, and so do a leave, a removal (which also withdraws the ask
  from the host) or a pairing cut. Nothing half-joined is persisted. An accept that fails on the host (the pairing was cut
  meanwhile) cannot be sent; the guest drops its ask in its own pairing-cut handling, which ends the mirror.
- **Trust limit of host consent:** the host cannot see what kind of agent a guest runs, so the ask rests on the guest Orcie
  setting `external: true`. A guest that leaves it out adds the agent like any C4 agent, without the ask. This is the same trust
  the pairing already gives the guest over its own agents' names and replies (C4): the host's owner chose to pair with that Orcie,
  and can cut the pairing or remove the agent from the room. The host cannot enforce it, so §9.6's host consent protects against
  a mistaken guest, not a hostile one.
- The grant is kept per (agent, room) at `GET/PUT /api/agents/:id/rooms/:roomId/grant`. It is owner-only and local: there is no
  frame for it. It is dropped when the agent is removed, the room ends or the pairing is cut. A re-add starts at `discuss`.
  Raising it to `execute` needs the owner's second step on the server (403 `2fa_setup_required`, audited as `owner.refused`);
  going back to `discuss` does not.
- The inbox item for a mirror carries `grant`. A direct chat has none, and the runner keeps today's arguments there.
- **No web UI yet** for the host's accept/refuse or the guest's grant: issue #1702. Until then the `room.external_ask` notice
  only says the agent stays out until the room's owner accepts it.

### 9.7 Recovery by task id, long turns and sleeping sessions (#1631 item E)

**The pilot's failure, as the target:** the connector waited about an hour and exited, the desktop session was started later,
and nobody got the result. Each piece below closes one part of that.

**On main (after 9.2):** a claim is the unit of work, and `reply` by claim id is idempotent. Done claims are pruned after one
day. The runner renews every `ttlMs / 3` (200 s), has no turn timeout of its own, and exits on a 401. A resume that fails for any
reason other than "session gone" releases the claim and retries later as a new claim.

**Change:**
- **The task id is the claim id.** It is shown on the conversation's status card ("task 3f9c…", first 8 characters) and in the
  runner's log, and it is the key for recovery. When the batch belongs to an Orcie task (9.4's `createdBy`), the claim also
  stores that `taskId`. New: `GET /x/v1/claims/:id` (the agent's own claims only, else `404`) ->
  `{claimId, conversationId, taskId?, state: open|waiting_session|done, expiresAt, posted?}`, and `GET /x/v1/claims?taskId=`
  -> `{items: [same shape]}`, that task's claims by this agent, newest first, at most 20: a client that lost its state (a
  reinstall, a new machine) can ask what happened to a task before it runs anything again. A released claim is not kept
  (`releaseClaim` deletes the row, unchanged), so it is `404` like a pruned one: in both cases nothing was posted under that id,
  and the batch is offered again as a new claim, so running it is safe.
- **Kept long enough to be found:** done claims are kept `EXTERNAL_LIMITS.claimKeepDays` (7) instead of one day, so a reply
  replayed after a weekend's upgrade still returns the same `posted` and does not post twice. The claims table is part of the
  normal migrations; a server upgrade or restart keeps open and done claims, and an open claim's TTL is counted from its last
  renewal, so a restart shorter than the TTL loses nothing.
- **Client upgrades:** the runner's state file gets `version: 1`; every later runner reads every earlier version (only adds
  keys), so a saved answer (`pending[c].text`) from the old runner is replayed by the new one under its claim id, without a
  rerun. A runner that cannot read the state file refuses to start (exit 2) rather than starting with an empty one.
- **Long turns (over an hour):** a claim has no maximum age; it stays open while renewed. The runner renews every 25 s (also
  the #1661 heartbeat) and never times a turn out by itself. The status card shows total time and time on the current step from
  the claim and its steps, so a 3-hour turn stays trackable; after `stallMinutes` with no step it shows `stalled` (9.5).
- **The runner never gives up while idle:** it exits only on a signal, a 401 (token revoked, agent laid off) or `426 upgrade
  required` (#1661). No idle timeout, no "waited too long". Network errors back off to 60 s and keep trying, forever.
- **A session that is not loaded is woken, not skipped:** work for a conversation whose CLI session is not running starts it
  headless with `resumeArgs` (today's behaviour, now a stated rule). If the session is held by another program, the adapter's
  new optional key `sessionBusy` (plain text, not a regex: 1 to 5 strings of 1 to 200 characters, matched as case-insensitive
  substrings against the last 8000 characters of stderr, so the check is linear and cannot hang the runner) says so; the
  runner then keeps the claim, renews it with `working {on:true, claimId, waiting:"session"}`, which puts the claim in state
  `waiting_session`, and retries every 30 s; the next renewal without `waiting`, a step or the reply clears it.
  That one state is what the status card shows ("waiting for the session", with the queue length behind it), what
  `GET /x/v1/claims/:id` returns and what the runner logs; it is not a progress step. The desktop app and the connector never
  use the session at once, because the runner only starts the CLI and the CLI's own lock decides.
- **Busy work queues:** one queue per conversation, or per session under 9.1; messages that arrive during a turn form the next
  claims in seq order (9.2, unchanged). The status card's "queued (N waiting)" is the count of unseen messages after the claim's
  `upto`, which the server already knows.

**Trust:** `GET /x/v1/claims/:id` returns only the agent's own claims and never message text (the posted message is returned
as its `MessageView`, which the agent could read anyway). `sessionBusy` is checked like the other adapter keys: no shell,
bounded; it is never compiled as a regex (no ReDoS).

**Tests first** (`external-api.test.ts` with a fake clock and an in-process restart; `tools/orcie-external.test.mjs`):
1. The pilot's case end to end: the runner is up, the fake CLI says "session busy" for 70 min, then frees it: one turn runs,
   one reply posts, the claim id is the one from the start, and the claim was in state `waiting_session` throughout (card and
   `GET /x/v1/claims/:id`).
2. Idle for 2 h (fake clock), the runner is still polling; it exits only on 401, 426 or SIGTERM.
3. A 2 h turn with renewals every 25 s: the claim stays open, then the reply posts once with total time on the card.
4. Server restart between `reply` and a repeated `reply` with the same claim id: one message, same `posted.seq`.
5. Client upgrade: a state file written by the previous release with a saved answer is replayed by the new runner; the CLI does
   not run. An unreadable state file: exit 2, file untouched.
6. Day 6 after a reply, a repeat returns the same `posted`; day 8 it is `404` and nothing posts.
7. `GET /x/v1/claims/:id`: own claim -> state and `posted`; another agent's -> `404`; a released claim -> `404`; the body holds
   no message text beyond the posted `MessageView`. `GET /x/v1/claims?taskId=` returns only this agent's claims for that task,
   newest first, at most 20; an unknown or another agent's task -> `{items: []}`.
8. A bad `sessionBusy` (not an array of strings, 6 entries, an empty string, 201 characters) is refused at start. `(a+)+$`
   is matched as literal text: 8000 characters of `a` on stderr return at once and do not count as busy.

### 9.8 One protocol for every vendor, documented so an agent can connect itself (#1631 item E)

**On main:** the runner's built-in `claude` and `codex` presets are adapter objects in `PRESETS`, and the output readers are
by format (`claude-json`, `codex-jsonl`, `text`), not by vendor. DeepSeek (D138) and others need an `--adapter` file.
`docs/ops/external-agents.md` is written for a person.

**Change:**
- **No vendor code in core.** The presets move to adapter files (`tools/adapters/claude.json`, `codex.json`, `deepseek.json`)
  loaded by the same `validateAdapter` path as a user's file; `--cli <name>` becomes "load the shipped file `<name>.json`".
  The server has no vendor name in `/x/v1` at all. A check in CI fails if `tools/orcie-external.mjs` or
  `packages/server/src/adapters/http/external-api.ts` names a vendor outside comments.
- Every vendor uses the same calls in the same order: `claim` -> `working`/`progress`/`ask` -> `reply` or `ack`. The adapter
  format (version 1) is documented key by key, with the three shipped files as examples.
- **Docs an agent can follow:** a new `docs/ops/external-agents-protocol.md` (English) and `.zh-CN.md`: every `/x/v1` route
  with its closed body, its answers and errors, one example call each, the claim life cycle as a numbered list, and a
  "connect yourself" section of numbered steps an agent can run with only a shell and the token in its environment. The
  person-facing page links to it.

**Tests first:**
1. The runner test suite runs once per shipped adapter file against fake CLIs, with no per-vendor branch in the test.
2. The vendor-name check fails on a planted `if (cli === "codex")` and passes on main after the move.
3. A docs check: every route the `/x/v1` handler in `external-api.ts` matches (plus `/link`) appears in both protocol pages,
   and the two pages list the same routes; a new route without docs fails CI.
4. Acceptance (QA, once per release that changes `/x/v1`): a fresh agent gets only the protocol page and a token and connects,
   claims, replies and acks; the walk is filed in `docs/walks/`.

### 9.9 The external connections registry (#1661)

Its design is in `docs/design/d1661-external-registry.md`. It adds no second channel: registration is one call at start, and
the heartbeat is the 9.2/9.7 claim renewal and the inbox long poll.

### 9.10 Personal to-dos on `/x/v1` (#1669)

[automapal-orcie-be-4] The design is in `docs/design/d1669-personal-todos.md`. An agent can hand a person in its room a to-do
and later read what happened to it. A BYO agent uses these routes. A built-in agent uses the tools `list_todo_recipients`,
`assign_todo`, `check_todo` and `withdraw_todo`, which call the same service and refuse with the same codes. All of them are
allowed in a tainted turn. An agent asks for a person's work here; it gets no new rights.

- `GET /x/v1/todos/recipients[?conversationId=]` -> `200 {recipients: [{id, name, role}]}`: the people in the room who may
  get a to-do. Without `conversationId` it uses the room of the open claim. A room the agent can't see is `404 not_found`.
- `POST /x/v1/todos {recipientId, title, body?, action?, links?: [{label, url}], due?: "YYYY-MM-DD", key?, conversationId?}`
  -> `200 {todoId, state: "open"}`. An `Idempotency-Key` header works like `key`. The same key again returns the same to-do
  and does not add a second one. The source room is the open claim's room, else `conversationId`, else the agent's only room.
  The assigner A is the latest member or owner who sent a message in the open claim. With no such message, A is the person who
  registered the agent. A must be allowed to give work in the room, else the call is refused with `forbidden_perm`.
- `GET /x/v1/todos/:id` -> `200 {todo}`. Only the assigning agent can read it; for anyone else it is `404 not_found`.
- `POST /x/v1/todos/:id/withdraw {}` -> `200 {todo}`. A closed to-do is `409 todo_closed`, and the body still has the `todo`.

**Refusals** are `{error, code}`: `bad_body` (400, an unknown or wrong field), `cross_room` (400, a `conversationId` that is
not the source room), `too_long`, `bad_link` (https only), `bad_due` (from today up to the last allowed day) (400),
`not_a_room`, `not_in_room`, `forbidden_perm` and `recipient_not_eligible` (403), `not_found` (404), `todo_closed` (409) and
`too_many_todos` (429).

**The result** shows up in the inbox as a system message in the source room: `To-do <id> for <agent>: <state> ...`, with
`meta: {todoId, state}` (state: `done`, `rework`, `rejected`, `withdrawn` or `expired`). When the recipient adds a note the message is
tainted. Only the assigning agent is woken. For a built-in agent, A in a turn is the latest member or owner sender among the
turn's new messages. A turn with no such line (a scheduled turn) has no A: as d1669 §3 says, check 2 is skipped and the card
shows no "on behalf of". [automapal-orcie-be-4]
