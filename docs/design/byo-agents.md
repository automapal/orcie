# Bring your own agent (BYO): design

Author: [automapal-orcie-be-4]. Status: proposed (issue #227, ARCHITECTURE roadmap row BYO, owner 2026-12-05). This is the
first step the issue asks for: how an existing agent connects, what it keeps, and the trust rules. It goes to QA and the
lead before any code. Related: D43 (external agents), D114 (host agents, #195), D30 and D46, D88, D106, C3 and C4.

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
   the agent reads when it chooses to. This is the only mode where Orcie cannot cause a turn. Owners run `orcie-external link` once (the token is saved privately,
   mode 600) and register just `orcie-external mcp` with the session; do not put ORCIE_TOKEN in the session's MCP config, where the agent can read it.
3. **Host session (D114, already there).** When the agent should live in tmux on the same Mac under Orcie's hooks, the
   owner hires it as a host agent instead. Not changed here.

**Pairing instead of a pasted token (slice 2).** The agent's page shows one command and a short code:
`orcie link --cli claude --code K7QM-2XPD`. The code is single use, valid 10 minutes, bound to the agent, and stored hashed.
`orcie link` trades it for the agent token over the listener, writes the token to its state folder (mode 700, file 600) and
never prints it. The token is the same kind D43 describes (random, hashed, header-only, revocable). Today's socket trick stays:
the CLI the runner starts never sees the token, only a local mode-600 socket that forwards `read` and `send` for this one
agent. Attempts to redeem a code are rate limited like failed auth (10 per address, 60 s lockout) and audited.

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
   runner starts a turn; the server marks inbox items `wakes: true|false`.)
6. **No shared rooms of other Orcies by default (new, matches D114).** A BYO agent is not offered to C4 rooms and takes no
   turn in a guest room; D119's "Don't add to shared rooms" is on for it and can be changed only by the owner.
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

Live terminal sessions are D114 and are not repeated here.

## 6. Failure modes

| Case | Result |
|---|---|
| Runner offline | the agent shows "last seen" and no `working`; messages wait in the inbox; Orcie never times out the sender |
| Token revoked or agent laid off | an open poll ends 401; the runner stops and says why |
| The CLI exits non-zero | the runner posts nothing, marks the batch handled once, and shows an error line in its own log, not a message |
| The owner's subscription hits its limit | the runner posts one system-style notice, then idles until reset; nothing retries in a loop |
| Pause all | the inbox is empty with `blocked`; the runner idles |

## 7. Open questions (for the lead and owner)

1. Should the owner be able to **vouch** for an agent they run on their own machine (untaint)? This design says no.
2. Should the runner be allowed to start turns on a **member's** post if the owner opts in per room (D108-style)? Default no.
3. Is **token estimation** by message size good enough for D120's counters, or do we show "n/a" for BYO agents?
4. Should the host agent (D114) be allowed to run **Codex** in the same slice as the Codex runner? Separate, not needed here.

## 8. What this does not change

The `/x/v1` routes and limits (add `link` and the `wakes` field only), D43's taint, the D114 host agent, the vault, the
model tunnel, and the C3/C4 rules.
