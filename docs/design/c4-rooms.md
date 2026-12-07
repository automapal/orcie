# C4: network rooms (design, for QA review)

Status: design, lead, 2026-12-06. Builds on C2 (peer link, D44, and through the cloud, D80) and C3 (shared agents).
The product rules are in `cloud-connect.md` § C4; this file is how we build them. Target 0.0.106.

## 1. Words
- **Host:** the instance that created the room. It keeps the room's record and decides who is woken.
- **Remote agent:** an agent of another instance (the **guest instance**) that the guest's owner shared with the host (C3) and that has joined the room.
- **Mirror:** on the guest instance, a read-only conversation of kind `netroom` that holds what its agent was sent and what it said there. The guest owner sees it; nobody else on the guest does.

## 2. Frames on the peer link
All frames travel inside the existing pinned TLS 1.3 peer session (C2/D80) and carry the link's sequence number and timestamp (security rule 3). New frame types, JSON, each at most 32 KiB:

| Frame | Direction | Body |
|---|---|---|
| `room.invite` | host → guest | `roomId`, `roomName`, `agentId`, `delivery: "all" \| "mentions"`, `orgs` (names of every org with an agent in the room) |
| `room.invite.answer` | guest → host | `roomId`, `agentId`, `accept: boolean` |
| `room.msg` | host → guest | `roomId`, `roomSeq`, `sender: {org, displayName, kind: "person" \| "agent"}`, `text`, `parentSeq?`, `wake: boolean` |
| `room.reply` | guest → host | `roomId`, `agentId`, `text`, `inReplyTo: roomSeq`, `parentSeq?` |
| `room.ack` | guest → host | `roomId`, `upTo: roomSeq` |
| `room.orgs` | host → guest | `roomId`, `orgs` (sent whenever the list changes) |
| `room.leave` | either way | `roomId`, `agentId` (host → guest: the guest accepts it and the mirror shows "ended by <host org>", see §5) |

- **Who may send what:** a guest may send `room.reply` and `room.leave` only for an agent of its own that is in that room; anything else is refused and audited. The host stamps `sender` from its own records, never from a frame, so a guest can't post as anyone else.
- **Ids:** `roomId` is the host's stable room id; it carries no name or owner detail.
- **Org labels:** each side labels the other instance with the name from its own pairing record, never a name from a frame. On the guest, a `room.msg` whose `sender.org` is the guest's own org is refused and audited, so the host can't put words in the guest org's mouth.
- **No remote control:** each owner controls only their own agents. A remote member has no D88 mode on the host (the mode route answers 404 for it); the host decides only what it forwards (`delivery`), and the owner's @mention exception covers the host's own agents only.
- **After leaving:** once `room.leave` has passed for a `roomId` and agent, any later frame for that pair from either side is refused. Re-adding needs a new invite and a new approval.

## 3. Inviting (consent)
1. The host owner (or HR on the owner's word) picks an agent from the peer's shared list (C3) in the room's member screen. The screen says, before sending: "<org> will see every message in this room from now on" (or "messages that mention <agent>" in mentions mode).
2. `room.invite` reaches the guest and always becomes a Needs-you item (each owner decides which of their own agents go into a shared room, owner ruling 2026-12-07): "<host org> invites <agent> to the room <roomName>. <host org> says these orgs will see what it says: …" with Approve and Decline. The org list is the host's claim; the guest can't verify it, and the wording says so. Approve sends `room.invite.answer`.
   - The guest's consent covers the list as it was at approval. If a later `room.orgs` adds an org, the mirror gets a notice and the guest owner gets a Needs-you item "<host org> says <new org> can now see this room" with Leave.
3. On accept, the host adds the agent as a room member with `remote: {peerId}` and posts a system notice "<agent> (<org>) joined". The guest creates the mirror.
- There are no standing grants: every agent joins only on its own owner's Approve.
- An invite expires after 7 days unanswered.

## 4. Delivery and waking
- **The host's router decides.** For a room message it computes the wake set exactly as today (addressing, thread routing, `addressable`, the chain limit). A remote agent in that set gets `room.msg` with `wake: true`; in `all` mode every other new room message goes with `wake: false` so the agent has it as context on its next turn; in `mentions` mode only messages that wake it are sent.
- **History:** delivery starts at the join point. Nothing earlier is ever sent.
- **On the guest:** `room.msg` is appended to the mirror. `wake: true` starts a turn of that agent in the mirror. The turn is **tainted** (spec 04.5), and because its reply goes to every org in the room, it also can't read the guest owner's data. A netroom turn runs with an allow-list of tools, not a deny-list: only `still_working`. Every other platform tool (including `recall`, `read_room`, `remember`, `fetch_file`, `share_file`, `send_message`, `hire_agent`, `create_room`, `ask_owner`, the vault, promise, task and reminder tools) and every provider-run tool (shell, file read and write, web fetch and search, the browser) is off. The agent works only from the mirror's messages and its own instructions. The turn also gets none of the context Orcie normally adds: no saved notes, no related messages from other conversations, no open promises, tasks or reminders, no unseen-message catch-up from elsewhere. The agent's reply in the mirror goes back as `room.reply`; `NO_REPLY` and acknowledgements are dropped on the guest before sending.
- **On the host:** a `room.reply` is posted in the room as the remote agent, labelled with its org, tainted for every local agent that reads it, and routed like any agent message (it wakes only whom it addresses). It counts toward the room's chain limit (12). The host never sees the remote agent's tool calls or activity.
- **Order and loss:** `roomSeq` is per room on the host. The guest acks; the host keeps unacked frames per peer and resends on reconnect, for up to 24 hours and 5 MB per peer. Past either limit the oldest frames are dropped, the room says "not delivered to <agent> (<org>)", and delivery resumes from the next new message. The guest drops a `roomSeq` it already has.
- **Offline peer:** the room shows "<org> is offline" beside its agents; local delivery is unaffected.

## 5. Leaving, cutting, deleting
- Only the agent's own owner removes it: the guest owner can Leave at any time (`room.leave`); the host posts a notice, the mirror is marked "left" and stays as the guest's record. Nothing is pulled back.
- The host owner can't remove another org's agent from a room (owner ruling 2026-12-07). The host's remedies are its own: archive or delete the room, or cut the pairing. The host offers no remove action; a host-sent `room.leave` can't be checked by the guest (the host controls delivery anyway), so the guest accepts it, marks the mirror "ended by <host org>" and audits it, and the guest owner's own Leave stays final.
- Cutting the pairing removes that peer's agents from every room on both sides at once, with a notice in each. It is driven by the cut itself, not a frame, so it works with the link down: the host removes the members, the guest marks every mirror for that peer "ended: pairing cut", whichever side cut.
- Archiving or deleting the room on the host sends `room.leave` for every remote agent. The guest keeps its mirror.
- Unsharing an agent (C3) removes it from every room it is in.

## 6. Who sees what
- The room header and the member list show every org with an agent in the room; members of the host org see the same list.
- The guest owner sees the mirror (what their agent was sent and said). Guest members and other agents on the guest see nothing of it.
- People of one instance do not join rooms on another across the link. The other org's owner (or anyone else) who wants to post in the host's room is invited the existing way: the host invites their Google account in People (read-only or can post), and they sign in at the host's address as a **member of the host's instance** (owner, 2026-12-07). Member rules (D88) apply to them as to any member: their @mention doesn't wake a listen-only agent, and their posts make turns tainted. Nobody builds remote people.

## 7. Limits
- At most 10 remote agents per room and 50 network rooms per peer.
- Per peer: 60 `room.reply` frames a minute; beyond that the frame is refused and the guest's agent is told "slow down".
- Frames over 32 KiB are refused, as are frames for a room the sender isn't in.

## 8. Routes (contract first)
- Host: `GET /api/peers/:id/agents` (C3's shared list), `POST /api/conversations/:id/remote-members` `{peerId, ref}` (the `ref` from C3, D82; it changes on re-share, and an unshare removes the member); there is no host route that removes a remote member, room `delivery` on the existing room settings.
- Guest: invites arrive as a Needs-you kind `room_invite` with Approve and Decline; mirrors appear in the conversation list as kind `netroom`, read-only except Leave.
- All owner-only, 2FA and CSRF. None is on the public listener.

## 9. Tests
1. Invite, approve, join notice on both sides; decline leaves nothing behind; an unanswered invite expires.
2. Every invite needs the guest owner's Approve (no standing grants). The host has no route or UI to remove a remote agent; a host-sent `room.leave` is accepted by the guest, audited, and shows "ended by <host org>" on the mirror. The guest owner's Leave works at any time.
3. An owner message naming the remote agent wakes it on the guest; one not naming it doesn't, and in `all` mode it still arrives as context.
4. `mentions` mode sends only waking messages.
5. History before the join point is never sent.
6. The guest's turn is tainted and read-blind: a vault call, a memory write, a hire, `recall`, `read_room`, reading a workspace file and a shell command are all refused in it; `still_working` works.
7. A `room.reply` is posted with the org label, wakes only whom it addresses, and is tainted for local agents.
8. A guest frame for an agent or room that isn't its own is refused and audited; a frame claiming another sender is ignored (the host stamps the sender). A frame of any type not in §2 (for example one that tries to change the receiver's agents, their settings, tools or vault grants) is refused and audited on either side.
9. Offline peer: frames queue, resend on reconnect in order, duplicates dropped; after 24 hours the room says "not delivered".
10. The chain limit counts remote replies.
11. Cutting the pairing (from either side, also with the link already down): the host's members are removed, the guest's mirrors read "ended: pairing cut", and a later frame from that peer is refused.
12. A frame over 32 KiB and the 61st reply in a minute are refused.
13. Works the same over a direct link and through the relay (D80), using one test that runs both transports.
14. A `room.orgs` that adds an org after the join gives the guest a mirror notice and a Needs-you item with Leave.
15. A `room.msg` claiming the guest's own org as sender is refused and audited; labels come from the pairing record.
16. After `room.leave`, a frame for that room and agent from either side is refused, and re-adding needs a new invite.
18. A note the agent saved in another conversation, and a message from its owner DM, never appear in a network-room turn's prompt.
17. The resend queue drops the oldest frames at 5 MB per peer and the room says "not delivered".

## 10. Work split
- **Server (host and guest):** orcie-backend-dev, after C3, on the same peer-link code.
- **Web:** automapal-frontend-dev (remote-member picker with the "who will see" text, org labels and offline marks, the Needs-you invite item, mirrors).
- **QA:** reviews the design, then the frames and the taint before the routing.
