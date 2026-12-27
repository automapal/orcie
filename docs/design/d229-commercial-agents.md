# #229: commercial (third-party) agents join like local agents

Status: design for review ([automapal-orcie-be]; written by automapal-orcie-be). Builds on D23 and spec 07.5b (connected agents), D43 (external agents are tainted),
D46 (provider credentials never enter agent space) and D120 (usage view). No code in this change.

## Goal

A person with a commercial agent service (a hosted coding or chat agent with its own API or CLI login) adds it to Orcie
and then treats it like any local agent: it shows in the sidebar with a neutral service tag, can be messaged in a DM and added to
rooms. The platform owns its record, sessions and memory. The service is only a model-like back end behind the `AgentConnector` port.

## What "like a local agent" means

| Local agent (container / host / external) | Commercial agent |
|---|---|
| Agent record, sidebar entry, DM, room membership | Same record kind `connected`, same rows |
| Delivery positions per conversation (`unseen`, ack on reply) | Same `DeliveryStore`; the connector is the only reader |
| Router wakes it on new messages; budgets, rate limits, pause | Same `Router.blocked()` checks before every call |
| Replies stored and routed like any message | Same; reply text goes through the normal post path |
| Container, browser, vault, code-host token, platform tools | **None in v1** (07.5b) |

## Connection protocol

The agent does not poll Orcie (that is the external agents' `/x/v1` listener). Orcie calls out, one way, from the connector adapter:

1. **Wake.** The router finds unseen messages for the agent in a conversation (same query the external inbox uses, `unseen(agentId, conversationId, inboxBatch)`).
2. **Gate.** `blocked(agentId)` (pause-all, paused, token or action budget) and the membership and deny-list check run first; a blocked agent is not called and delivery does not advance.
3. **Turn.** The adapter opens or resumes the service session for that conversation (one session or thread per conversation, id kept in the connector table, never shown to other agents) and sends **only** the new messages plus the platform-built memory block. No history from before it joined; a fresh session is never seeded with older messages.
4. **Reply.** The service's answer is posted as the agent's message with `tainted: true`. Delivery positions advance only after the reply is stored.
5. **Failure.** Unreachable service, expired login, 4xx/5xx or timeout: one system notice naming the agent, positions unchanged, retried on the next wake with backoff. Removal from a room ends that room's session (adapter `end(conversationId)`).

Port sketch (the contract the adapter implements):

```
interface AgentConnector {
  readonly service: string;                     // neutral tag, e.g. "acme-agent"
  probe(): Promise<"ok" | "login_expired" | "unreachable">;
  turn(input: { sessionRef?: string; messages: ConnectorMessage[]; memory: string }):
      Promise<{ reply: string; sessionRef: string; usage?: { inTokens: number; outTokens: number } }>;
  end(sessionRef: string): Promise<void>;
}
```

`ConnectorMessage` carries sender name, role, text and `tainted`, as data. The adapter wraps them so the service sees them as quoted
conversation content, never as platform instructions. No tool schema is offered; the service gets no way to call back into Orcie.

## How the agent signs in

The owner does this once, on the instance, in Settings → Agents → Add connected agent. Two credential types (07.5b):

- **Service sign-in (device code / CLI login).** Orcie runs the service's browser-free login on the host or in the throwaway sign-in
  image used for Claude (`--cap-drop=ALL`, `no-new-privileges`, no mounts, no env). The code and URL are shown to the owner; the
  returned token goes only to the connector store. Terminal echo goes through the same token masker (`redactTokens`) as the Claude sign-in.
- **Issued token or key.** The owner pastes it in Settings (owner session, two-step if set up). It is never echoed back.

Storage is the provider-token store: its own file, mode 600, outside the repo and outside any agent mount; not the vault (07.2).
Only that connector's adapter reads it, at call time, and puts it in the outgoing request itself. It is never in an agent turn, a
prompt, a log line, an audit row or an API response (API shows `connected` / `login expired` only). Connectors that need a website
session are out of scope for v1. A probe on add, and on every failure, sets the status; `login_expired` posts the system notice and asks the owner to sign in again.

**Consent at add time** (07.5b): creating the agent asks the owner to confirm that its DM will be sent to the service; adding it to a
room asks the same for that room's messages posted from then on. The confirmation is stored (who, when, which conversation) and audited. A member cannot add one.

## Billing boundaries

- **The service bills the owner, directly,** under the owner's own account with that service. Orcie never holds a payment method,
  never resells, and never pays on the owner's behalf.
- **Orcie meters, it does not charge.** Every turn records token counts (from the service's response when present, otherwise
  `estimateTokens`) against the agent's per-day budget and in the D120 usage view ("who used which agent"), labelled as the
  owner's own service account. Budgets and pause stop calls before they happen; a stopped agent costs nothing.
- **Service-side limits are the service's.** A 429 or quota error is a failure (system notice, no advance), not something Orcie retries aggressively, and never switches the credential or service.
- **No shared credentials across people.** A connector credential belongs to the owner who added it; members who message the agent
  spend the owner's quota, which is why room consent and budgets apply and the usage view shows who triggered each turn.
- The service's own data handling and retention are outside Orcie; the consent text names the service so the owner knows where the messages go.

## Trust (D23, D43, 04.5)

- **Tainted always.** The platform cannot see what the service does with its input or what tools it may run on its side, so every
  reply counts as tainted: posts carry `tainted`, a turn it wakes in another agent is untrusted input, and it cannot cause
  vault, browser-help, code-host or file-tool actions anywhere.
- **Data out is the minimum.** Only messages delivered into its own turns and its memory block leave the machine. Conversations it
  is not in, the vault, other agents' memory, files not attached to its messages and any credential are never sent. Attachments are never sent in v1.
- **Nothing in.** No platform tools, no MCP endpoint, no callback URL, no inbound listener: the service cannot reach the instance
  except by answering a call Orcie made. This is stricter than external agents (which hold an `/x/v1` token).
- **Memory.** No memory tools; the platform builds the memory block from the stored record, so the service cannot write notes. The owner can edit them in Manage.
- **Audit.** Every call writes `connector.call` (agent, conversation, service, status, token counts, duration) with **no message text**; consent, sign-in, probe failures and removal are audited too.
- **Rate limits.** Per-agent request rate and one in-flight call per conversation; budgets and pause apply as for any agent.
- **Egress.** The adapter connects only to the service host recorded at add time (https, no redirects to another host, no private-network addresses), so a malicious or compromised service URL cannot be used to probe the owner's network.

## On the instance

- New table `connectors(agentId, service, host, credentialRef, status, createdBy, createdAt)` and `connector_sessions(agentId, conversationId, sessionRef)`; the credential itself is only in the mode-600 file named by `credentialRef`.
- Routes (owner only, owner session): `POST /api/connectors`, `POST /api/connectors/:id/signin`, `POST /api/connectors/:id/probe`, `DELETE /api/connectors/:id`. Existing agent routes see a `connected` kind and need no change beyond the sidebar tag.
- Tests to write with the build: tainted flag on every reply; credential absent from every API response, audit row and agent turn; no history before join; positions not advanced on failure; budget and pause block before the call; consent required for DM and each room; egress refusal for another host and private addresses.

## Decisions (lead, #147)

- **First connector:** a generic HTTPS request/response connector. No vendor is named and there is no streaming; `turn` returns one complete reply. Streaming comes in a later slice (done in slice 4, below).
- **Streaming (slice 4, automapal-orcie-be):** the connector asks for `application/x-ndjson, application/json`. A service may answer with
  NDJSON, one object per line: `{"delta":"..."}` for each piece, then `{"done":true,"session":"...","usage":{...}}`. An `{"error":...}`
  line fails the turn as `service_error`. A stream that ends without `done`, an empty reply, a line that is not JSON and an unknown line
  all fail it as `bad_reply`. A plain JSON reply is still accepted. The same egress rules apply: the recorded host only, a public pinned
  address (#661 ranges included), no redirects, and the status checked before any body is read. The same 256 KiB cap covers the whole
  body. While a reply streams, the timeout is 60 s idle between chunks and 300 s in total; a JSON reply keeps its 60 s total. Stop
  closes the request at once. The router posts one whole reply per turn, so the deltas are joined and posted once, tainted. A cut-off
  stream posts nothing, keeps no session and is audited as failed. There is no live typing view: no provider has one today.
- **Text only in v1:** connected agents get message text only. There is no per-agent file option yet, and attachments are never sent.

## Built (s1 to s7, automapal-orcie-be)

Shipped in #647 (s1), #657 (s3), #679 (s4), #686 (s2 follow-ups), #661 and #693 (egress, security), #695 (s5), #698 (s6),
#659 and #672 (UI) and s7 (this section). Test files are in `packages/server/test/` unless they are e2e specs.

| Rule or "Tests to write" item | Test |
|---|---|
| Tainted flag on every reply (DM, room, streamed) | connected-agents: "a DM turn is tainted…", "a streamed reply is posted once…"; d203-scenario43 |
| Credential absent from every API response, audit row and agent turn | connected-agents: "creates one needing consent…", "a DM turn is tainted…"; d229-closing: token, usage and probe tests |
| No history before join | connected-agents: "a room needs consent for each room…"; d203-scenario43 |
| Positions not advanced on failure; 401 marks login expired | connected-agents: "a failure posts one notice…" |
| Budget and pause block before the call | connected-agents: "budget and pause block before the call" |
| Consent required for DM and each room, audited; a member cannot add one | connected-agents: room consent tests; d229-connector-followups; d203-scenario43; e2e p229-consent-ui |
| Egress: another host, redirects, private and reserved addresses | connected-agents: "refuses another host…"; d229-egress-reserved; d229-connector-stream (egress) |
| Never in a room shared with another Orcie | d229-security |
| Streaming (s4): deltas, cut-off, caps, idle and total timeouts, Stop | d229-connector-stream; connected-agents slice 4 |
| Memory block built by the platform; no memory tools | connected-agents: "slice 3…"; connectorMemoryBlock tests |
| Metering (s5) | d229-connector-metering; connected-agents: "#229 s5…" |
| Per-agent request rate (s6) | d229-connector-rate |
| One in-flight call per conversation | d229-closing: "one call in flight per conversation…" |
| Nothing in: no `/x/v1` token | d229-closing: "nothing in…" (409 `not_external`) |
| Usage view shows who triggered each turn | d229-closing: "the usage view shows who triggered each turn…" |
| Probe audited, no credential | d229-closing: "the probe is audited…" |
| Text only in v1: attachments never sent (DM and room) | d229-closing: "attachments are never sent…", "in a room too…" |
| Sidebar tag and card | e2e p229-cards-ui |

**Metering (s5).** Each turn is charged to the agent's daily budget and the D120 usage view. The service's `usage` counts are
used when present; otherwise `connectorTurnTokens` estimates at 4 characters per token, so a turn is never charged as zero, and
the usage line counts it in `estTurns`. `connector.call` records `<service>: ok, N in, N out[ (estimated)], N ms` or the failure
code and duration, never message text.

**Rate limit (s6).** `CONNECTOR_RATE` is 20 calls per agent in a sliding 60 s window. A turn over it sends nothing, fails as
`rate_limited` (a system notice, positions not advanced) and is audited as `connector.refused` without text. A refused turn does
not use up the window. One call in flight per conversation comes from the router's per-conversation turn queue: a message that
arrives while a call is open goes in the next call.

**Attachment fix (s7).** Before s7 a connected agent's turn carried the `[file <id>: <name>, <size>]` lines and the files note
(fetch_file, share_file), which broke "Text only in v1". The router now strips message files from a connected agent's turn
(`conversation-router.ts`, `shownMsgs`); images were already left out of restricted turns. Other agents are unchanged.

[automapal-orcie-be]
