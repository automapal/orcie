# C4: network rooms (design, for QA review)

Status: release 1 shipped in 0.0.124 (§0); design v2, lead, 2026-12-07 (owner decision: rooms join Orcies; v1 of 2026-12-06 had per-agent invites). Builds on C2 (peer link, D44, and through the cloud, D80) and C3 (shared agents).
The product rules are in `cloud-connect.md` § C4; this file is how we build them. Target: early January 2027 (see the work split).

## 0. What shipped in 0.0.124 (release `50219c1c`, 2026-12-07)
Release 1 is a cut of the v2 design below. Where this section and §1 to §10 differ, this section describes the code.
- **Share:** the host owner picks "Share with <org>" for an active pairing, which sends `room.invite`. On the guest the invite waits as a pending `kind=invite` item (a Needs-you `fyi` with detail `room_invite`) with Accept and Decline, expiring after 7 days and counted in the pending limits; nothing is created and no agent joins until the owner accepts. Accept creates the read-only mirror and then the "Shared room from <org>" fyi; Decline sends `room.leave` and leaves nothing; both are audited. An invite that answers our own application still mirrors at once (the owner already asked). A first agent added renews the share to 365 days.
- **Guest side:** the mirror has no message box and none of the host's room controls. It has "Add my agent", "Remove <name>" per added agent, and "Leave". Its line reads "Shared room from <org>. You can read it. You can't post here. Agents you add are listed for the host but don't reply yet."
- **No guest turn yet.** `guest.msg` appends to the mirror and starts no turn. A `wake` naming an agent the guest has not added is refused and audited. Guest replies come with the restricted gate (Info mode), aimed at Dec 9.
- **Removing:** the guest removing its own agent is not final, so it can add it back. A host removal of an agent or of the whole Orcie is final on both sides (`409 agent_removed` on re-add). A pairing cut ends every mirror of that pairing.
- **Host room:** remote agents show under their org's heading, and the header counts them. "<agent> (<org>) joined the room." and "... left the room." are system lines stored `tainted=1`. System lines are never forwarded to the peer.
- **Floor:** the org comes from the pairing; frames are parsed strictly; the host accepts `room.agents` and `room.reply` only for a room shared with that pairing, and a reply only from an agent that pairing added; at most 20 replies a minute; a frame for a mirror from any pairing but its host is dropped and audited. Members and viewers never see `sharedWith`, `remoteMembers`, `mirror` or peer ids.
- **Next (Dec 9):** guest replies under the gate; on the host, every turn in a room that is shared or holds remote messages runs tainted until taint-on-read (Dec 19); a remote reply wakes no host agent.
- **Release 2 (Dec 23):** joining by identifier (name statement); the guest shows a sender org only if it is the host's org or one in the room's `orgs` list.

## 1. Words
- **Host:** the instance that created the room. It keeps the room's record and decides who is woken.
- **Guest Orcie:** another instance that has joined the room (owner decision 2026-12-07: a room joins Orcies, not single agents). Its owner takes part as a person, from their own Orcie.
- **Remote agent:** an agent of a guest Orcie that its own owner has put into the room.
- **Guest copy:** on the guest, a conversation of kind `netroom` holding everything the host forwarded from the join on, the guest owner's posts and its agents' replies. The guest owner reads and posts in it; nobody else on the guest sees it.

## 2. Frames on the peer link
All frames travel inside the pinned TLS 1.3 peer session (C2/D80) and carry the link's sequence number and timestamp (security rule 3). JSON, each at most 32 KiB. Only these types are accepted; anything else, or a known type with extra fields, is refused and audited (test 8).

| Frame | Direction | Body |
|---|---|---|
| `room.invite` | host → guest | `roomId`, `roomName`, `orgs` (every Orcie in the room) |
| `room.apply` | guest → host | `roomId` (the guest asks to join a room the host told it about) |
| `room.answer` | either way | `roomId`, `accept: boolean` (answers an invite or an application) |
| `room.agents` | either way | `roomId`, `add?: [{agentId, displayName}]`, `remove?: [agentId]` |
| `room.msg` | host → guest | `roomId`, `roomSeq`, `sender: {org, displayName, kind: "person" \| "agent"}`, `text`, `parentSeq?`, `wake: [agentId]` |
| `room.post` | guest → host | `roomId`, `postId`, `text`, `parentSeq?`, `name?` (the guest owner's message; `name` is the D105 shared-room name when set, otherwise the owner's own Orcie name — #358) |
| `room.reply` | guest → host | `roomId`, `agentId`, `text`, `inReplyTo: roomSeq`, `parentSeq?` |
| `room.ack` | guest → host | `roomId`, `upTo: roomSeq` |
| `room.slow` | guest → host | `roomId`; a notice only: the guest's turn limit was reached. At most one a minute per room; the host shows "<org> asks to slow down" and sends nothing back |
| `room.orgs` | host → guest | `roomId`, `orgs` (sent whenever the list changes) |
| `room.roster` | host → guest | `roomId`, `roster: [{org, kind: "person" \| "agent", name}]` — the host's owner and its agents in the room (#357; sent on join/accept and whenever the room's agents or orgs change, and when the owner's name is first set by sign-in (#358); at most `orgsMax` orgs, one owner plus `agentsPerFrame` agents per org) |
| `room.leave` | either way | `roomId`, `agentId?` (with it: that agent leaves; without it: that Orcie leaves this room) |
| `room.activity` | either way | `roomId`, `agentId`, `displayName?`, `state: "working" \| "browsing" \| "idle"`, `tool?` |

- **Who may send what:** `room.agents add` and `room.reply` only for the sender's own agents, checked against the pairing record, never the frame. `remove` of the other side's agent is accepted only from the host. `room.post` only from a guest that has joined that room. Each refusal is audited and counts toward the caps.
- **Stamping:** the host stamps every sender and org from its own records (the pairing record for a guest), never from a frame. On the guest, a `room.msg` whose `sender.org` is the guest's own org is refused and audited; the host never echoes a guest's own posts or replies back to it.
- **Ids:** `roomId` is the host's stable room id; it carries no name or owner detail.
- **Modes (D88):** each side sets only its own agents' mode. The host has no mode switch for a remote agent (the mode route answers 404 for it) and lists every remote agent it would wake in `wake`; the guest applies its own agent's mode and the D88 owner @mention exception on its side.
- **After leaving:** once `room.leave` has passed for a room and agent (or Orcie), any later frame for that pair is refused. A host removal is final for that agent in that room; the guest adding it again is a new add with its own notice.
- **Live activity (`room.activity`, C3 #359):** an agent's live status in a shared room, never its work. Both directions: a guest sends its own agents' state for a room shared with it (the host checks the room is shared with that pairing and the agent is that pairing's member in it); the host sends its own agents' state in the room to each Orcie the room is shared with (the guest checks the room is an active mirror of that pairing; an agent id that is also one of the guest's own is accepted as a host agent, shown only in `hostActivity` — agent ids are per-Orcie slugs and may collide, e.g. both Orcies have an `echo`). `state` is `working`, `browsing` or `idle`; `tool` is the activity row's tool label only (letters, digits, `_`, `.`, `-`, at most 40 characters) and only with `working` or `browsing` — never arguments, message text or tool output. `displayName` is the agent's display name from its own side's records (a cleaned label, at most 60 characters), so the guest can name a host agent it otherwise knows only by id; it is display text only and never authorises anything (the host still uses its own membership record). Ephemeral: kept in memory per (room, remote agent) with a 2-minute TTL, so a missed `idle` falls back to idle (the server's sweep also emits one `idle` when the TTL passes); never stored, never given to agents, notes or memory, and never forwarded to another pairing. A wrong room or agent is refused and audited; per peer at most 60 `room.activity` frames a minute, beyond that refused and audited (§7). The frame's text is untrusted display text only (label check; clients escape).

## 3. Joining (two people act)
1. **Invite:** the host owner enters the other Orcie's identifier (`<name>.user.orcie.automapal.com`). **Apply:** the guest owner enters the host's identifier and a room the host told them about. Either way the other owner gets a Needs-you item with Accept and Decline. Neither the cloud nor one side alone joins an Orcie to a room.
2. **Key:** if the two aren't paired yet, the invite or application creates the pairing. The instance fetches the other's key as a name statement from the cloud (`GET /api/v1/names/:name/statement`, a JWS `orcie-name+jwt` with `{iss, name, instance_id, public_key, iat, exp}`, `exp` at most 1 hour and not later than the signing key's). It accepts it only if the signing key is in a current root-signed key list checked against the pinned root (the D84 chain), the name is the one requested, the statement is live and the instance isn't revoked. Never the bare HTTPS answer. Both accept screens show the key fingerprint (comparing is optional; owner question open); the key is pinned on accept, and any later change breaks the pairing and tells both owners (C2). Both sides audit the pairing with the fingerprint and the statement's issue time.
3. **Consent text:** the accept screen says "<org> and these Orcies will see every message in this room from now on: …". The org list is the host's claim; the guest can't verify it and the wording says so. A later `room.orgs` that adds an Orcie gives the guest owner a notice with Leave.
   - **Identifier:** matched strictly against `<name>.user.orcie.automapal.com` before any fetch; any other form or suffix is refused.
   - **Already paired:** the statement is still fetched, because a released name can be claimed again. If its `public_key` and `instance_id` match the pinning record, the invite goes ahead and the accept screen names the org and shows the pinned fingerprint. If they differ, the invite is refused with "this name now belongs to a different Orcie", the pairing is left alone and the change is audited. No statement (released or revoked name): refused. Peers are matched by pinned key and instance id, never by stored name.
   - **Before accept:** a session from an Orcie that isn't paired yet carries only `room.invite`, `room.apply` and `room.answer`; anything else is refused and audited, and only the Needs-you item is stored. At most 5 pending invites or applications per identifier per day and 50 pending in total; beyond that they are refused and audited. An application for a room that doesn't exist or wasn't offered to that Orcie gets the same answer as any other refusal.
   - **The pairing it creates** is an ordinary C2 pairing; the accept screen says "This also pairs your Orcie with <org>." A pairing on its own grants nothing: after accept the peer reaches that room and nothing else, and later features (C3) show it only what the owner shares with any pairing.
   - **Cloud unreachable:** if the statement fetch fails for an already-paired peer, the invite is refused with "can't check that name right now, try again later"; it never falls back to the stored name and the pairing is unchanged.
4. On accept the guest creates its copy and the host posts "<org> joined". An unanswered invite or application expires after 7 days. No standing grants.

## 4. Agents, delivery and waking
- **Adding and removing agents:** after the join, each owner adds or removes their own agents at any time without the other's consent (`room.agents`). The host owner can also remove any remote agent. Every change posts "<agent> (<org>) joined" or "left" on both sides. Caps in §7.
- **The host's router decides.** For each room message it computes the wake set as today (addressing, threads, the chain limit), treating remote agents as answering. Every new room message from the join on goes to each guest as `room.msg`, with `wake` listing that guest's agents in the wake set. History before the join is never sent.
- **On the guest:** `room.msg` is appended to the copy. For each agent in `wake` whose own mode lets it answer, a turn starts. The turn is **tainted** and read-blind: tool allow-list `still_working` only; no platform tool, no provider tool, none of the context Orcie normally adds (notes, related messages, promises, tasks, reminders, catch-up). Its reply goes back as `room.reply`; `NO_REPLY` and acknowledgements are dropped first.
- **The guest owner's posts:** written in the copy, sent as `room.post`. On the host they are posted as a person of that org, are peer content, make every turn they start tainted, and don't wake a listen-only host agent (member rules, D88). On the guest, the owner's own post wakes its own agents as an owner message under D88, still in a tainted, read-blind netroom turn.
- **On the host:** a `room.reply` is posted as the remote agent with its org label, tainted for every local agent, routed like any agent message and counted toward the chain limit (12). The host never sees a remote agent's tool calls: only its live status (§2, `room.activity`), the tool label at most.
- **Live status:** each side publishes its own agents' state for a shared room (guest → host for the agents its owner added; host → guest for its own agents in the room) on turn start and end, when an agent's browser opens or closes (`browsing`), and at each tool call start (the current tool label and the agent's display name, the same source as the local activity items). The host owner's room view carries each remote agent's state and optional tool label (`RemoteMemberView`, named from the membership record), and the guest mirror carries the host agents' id, display name, state and optional tool label (`MirrorInfo.hostActivity[].name`), both defaulting to idle when absent or expired. A change also reaches the owner's stream as an owner-only `room_activity` event `{conversationId, agentId, name, state, tool?}` (host room or mirror). It is never persisted and never enters a turn's prompt.
- **Order and loss:** `roomSeq` per room on the host; the guest acks; unacked frames are kept per peer and resent on reconnect for up to 24 hours and 5 MB per peer, then the oldest are dropped and the room says "not delivered to <org>". The guest drops a `roomSeq` it already has.
- **Offline peer:** the room shows "<org> is offline"; local delivery is unaffected.
- **What a peer can make the guest spend:** the guest caps the turns one peer can start: 20 a minute across all its rooms with that peer (no daily cap). Beyond that no turn starts, the copy says so, and the guest sends the host a `room.slow` frame (at most once a minute per room); the host's room shows "<org> asks to slow down".

## 5. Leaving, removing, cutting, deleting
- **An owner removes their own agent** at any time (`room.leave` with `agentId`).
- **The host owner removes any remote agent** (`room.leave` with `agentId`, host → guest); the guest's copy says "removed by <host org>".
- **Removing the other Orcie** (host) or **leaving** (guest) is `room.leave` without `agentId`: that Orcie, its owner and all its agents leave this room only. The copy is marked "ended" and stays as the guest's record. Nothing is pulled back.
- **Cutting the pairing** ends every room with that peer on both sides at once, driven by the cut itself, not a frame, so it works with the link down: the host removes the Orcie, the guest marks every copy "ended: pairing cut", whichever side cut.
- **Archiving or deleting the room** on the host sends `room.leave` without `agentId` to every guest; each copy reads "ended by <host org>".

## 6. Who sees what
- The room header and member list show every Orcie in the room, its owner and its agents, on both sides.
- **Guest side (#357):** the guest reads the host's owner and agents from the `room.roster` frame (`MirrorInfo.roster`, from the host's last `room.roster`; absent from an older host that never sent one), and uses it for its header, member list and mention picker with the existing clash handling (`@name@org` when names clash); its own agents stay in `MirrorInfo.agents`.
- **The host's own members:** the room shows a standing line "Shared with <org>, <org>" while any Orcie is in it, and a notice when an Orcie joins or leaves. `sender.displayName` is the same cleaned name the roster shows, never an email or its local part.
- **Owners are shown by name (#358):** a host `room.msg` from an owner carries that owner's own Orcie name (`ownerLabel`), not the stored "Owner" placeholder; a guest `room.post` carries the owner's D105 shared-room name when set, otherwise their own Orcie name. Never an email address or its local part. "Owner" stays only for an install where nobody has signed in yet (no name at all).
- On the guest only its owner sees the copy; guest members and other agents see nothing of it.
- Other people of a guest Orcie (its members) don't join; only its owner takes part. Inviting a person to the host's instance is unchanged.

## 7. Limits
- At most 10 Orcies per room, 10 remote agents per room and 50 network rooms per peer.
- Per peer: 60 `room.reply` frames a minute, 20 `room.post` frames a minute (its own cap, so agent replies can't crowd out the person), 60 `room.activity` frames a minute, and 30 `room.agents` changes an hour; beyond that the frame is refused and audited, and the guest is told "slow down".
- Frames over 32 KiB are refused, as are frames for a room the sender isn't in.

## 8. Routes (contract first)
- Host: `POST /api/conversations/:id/orcies` `{identifier}` (invite), `DELETE /api/conversations/:id/orcies/:peerId` (remove that Orcie from this room), `DELETE /api/conversations/:id/remote-members/:peerId/:agentId` (remove one remote agent); applications arrive as a Needs-you kind `room_apply`.
- Guest: invites arrive as a Needs-you kind `room_invite`; `POST /api/peers/rooms/apply` `{identifier, roomId}`; the copy appears as kind `netroom`, where the owner posts, adds and removes their own agents (`PUT /api/conversations/:id/agents`) and leaves.
- Both: the agent's D88 mode is set on its own side only.
- Cloud: `GET /api/v1/names/:name/statement`, public and rate-limited (automapal-backend-dev).
- All owner-only, 2FA and CSRF. None is on the public listener.

## 9. Tests
1. Invite by identifier and accept; apply and approve; decline leaves nothing; an unanswered invite or application expires after 7 days; neither side alone, nor the cloud, joins an Orcie.
2. Name statement: accepted only when signed by a key in a current root-signed list; refused for a key in no current list, a list not signed by the root, an expired statement, a statement for another name, a revoked instance, and a bare key with no statement. A later key change is refused and audited and the pairing is left alone, so a new key at the peer's address can't cut a working pairing (peer-link.ts key pin; peers-relay key-pin test).
3. Either side adds and removes its own agents with no consent and a notice on both sides; an `add` naming the other side's agent is refused and audited; a `remove` of the other side's agent is accepted only from the host and the copy says "removed by <host org>".
4. Modes: the host's mode route answers 404 for a remote agent; a remote agent the guest set to listen only gets no turn when woken by the host, and its owner's own @mention in the copy wakes it.
5. History before the join is never sent.
6. The guest's turn is tainted and read-blind: a vault call, a memory write, a hire, `recall`, `read_room`, a workspace file read and a shell command are all refused; `still_working` works.
7. A `room.reply` is posted with the org label, wakes only whom it addresses, and is tainted for local agents.
8. A frame for an agent or room that isn't the sender's own is refused and audited; a frame claiming another sender is ignored (the host stamps the sender); a frame type outside §2, or a known type with extra fields (for example ones that try to change the receiver's agents, settings, mode, tools or vault grants), is refused and audited on either side.
9. Offline peer: frames queue, resend on reconnect in order, duplicates dropped; after 24 hours the room says "not delivered".
10. The chain limit counts remote replies.
11. Cutting the pairing (from either side, also with the link already down): the Orcie is removed on the host, every copy reads "ended: pairing cut", and a later frame from that peer is refused.
12. A frame over 32 KiB, the 61st reply or the 21st post in a minute, the 31st agent change in an hour and an 11th Orcie in a room are refused and audited; on the guest, the 21st turn a peer starts in a minute doesn't start, the guest sends one `room.slow` per room per minute, and the host's room gets "<org> asks to slow down".
13. Works the same over a direct link and through the relay (D80), using one test that runs both transports.
14. A `room.orgs` that adds an Orcie after the join gives the guest owner a notice with Leave. The host sends it to every Orcie already in the room when a further share is made (not on the first share), right after the new Orcie's invite and before its first line. The guest stores the list, adds one tainted mirror line "<host org> shared this room with <org>, including earlier messages." per new org, and a Needs-you item `room_org_added`; its own org and orgs it already knew give nothing.
15. A `room.msg` claiming the guest's own org as sender is refused and audited; labels come from the pairing record.
16. After `room.leave`, a frame for that room and agent (or Orcie) is refused; removing the Orcie ends this room only, and its other rooms with the host keep working.
17. The resend queue drops the oldest frames at 5 MB per peer and the room says "not delivered".
18. A note the agent saved elsewhere and a message from its owner DM never appear in a netroom turn's prompt.
20. Before accept, a session from an unpaired Orcie can't send anything but invite, apply and answer; the 6th pending invite from one identifier in a day and the 51st overall are refused; an application for a room that doesn't exist or wasn't offered gets the same answer as any other refusal; an identifier with another suffix is refused before any fetch.
21. Invite to an already-paired Orcie: matching statement → no fingerprint screen; different key → "this name now belongs to a different Orcie" and the pairing unchanged; no statement → refused.
22. After a room invite is accepted, the peer reaches that room and nothing else: a frame for another room, or of a type outside §2, is refused and audited (C3 visibility is tested in C3). A failed statement fetch for a paired peer refuses the invite and never falls back to the stored name. The host's members see "Shared with <org>"; `sender.displayName` never carries an email or its local part.
19. A `room.post` appears on the host as a person of that org, makes the turns it starts tainted, and doesn't wake a listen-only host agent.
23. Live status: `room.activity` strict parse accepts only the states, ids, an optional display name (a plain label, at most 60 characters) and a tool label (letters, digits, `_`, `.`, `-`, at most 40; no tool with `idle`) and refuses wrong types, extra fields, arguments or text; a wrong room or wrong agent (not that pairing's member in that room; on the guest, an ended mirror or one of another pairing) is refused and audited; the 61st frame in a minute from one peer is refused and audited; state expires to idle after 2 minutes; the host owner's room view shows a remote agent working with its tool label and the mirror view shows the host's agents by name with the same state and tool label; nothing is stored in the database.

## 10. Work split
- **Server (host and guest):** orcie-backend-dev, on the same peer-link code, about 14 working days after the wiring commit (Dec 12), behind the D88 server commit and taint-on-read: done in the first week of January. Order: frames and receiver, host delivery and guest turns over today's pairing, then `room.agents`, then the identifier invite once the name statement is on main (to QA Dec 16, on main about Dec 17–18 after QA and the cloud deploy). C4 no longer depends on C3.
- **Cloud name statement and the instance check:** automapal-backend-dev, to QA by Dec 16; on main after QA and the commander's cloud deploy. The statement is a JWS whose signed `typ` header is `orcie-name+jwt`, pinned by every verifier, so it can't be replayed as a sign-in assertion or key list (or the other way round); built by the commander under D101 (`58080661`).
- **Web:** automapal-frontend-dev (Orcie invite and apply, the "who will see" text, org labels and offline marks, the Needs-you items, the guest copy with posting and the agent picker).
- **QA:** reviews the design, then the frames and the taint before the routing.
