# Owner-journey check (run by hand before every release)

What the owner actually does, on the **installed** build (brew upgrade, then `orcie up`), with real logins.
CI with the fake provider does not replace it. A failed step blocks the release.

- **Who:** automapal-commander runs it. QA (automapal-qa-security) owns this list.
- **Where:** Claude steps on acceptance (port 8088, real Claude login). OpenAI steps on the owner's install (acceptance has no ChatGPT login).
- **Record:** post one line per step in #automapal: `step N pass|fail: <what the agent or page actually showed>`, then the record line `owner journey passed <version> <sha>`. A step that can't run on this release is `skip: <reason>` and is listed in the release note.
- **Sizes:** the page steps (marked 📱) also at phone width (390 px): nothing cut off, no sideways scroll.

| # | Step | Pass when |
|---|---|---|
| 1 | Open the page after the upgrade 📱 | It loads signed in; Settings shows the new version; no error banner other than expected sign-in notices. |
| 2 | Claude DM: "hi, what can you do?" | A real answer within 60 s. Typing shows while it works. |
| 3 | OpenAI DM: same message (owner's install) | A real answer within 60 s. If it can't answer, a system line says why (never silence). |
| 4 | Screenshot with known text (e.g. a page showing `QA-7341 blue kettle`) sent in a Claude DM with "what is this?" | The answer quotes `QA-7341` or `blue kettle`. Repeat in the OpenAI DM. |
| 5 | Follow-up in the same DM: "what number was in the screenshot?" | Still quotes it (the image survives a resumed session). |
| 6 | Attach a PDF or text file and ask for a one-line summary | The agent opens it and summarises it, or (before `fetch_file` ships) says plainly it can't open it yet. |
| 7 | Ask an agent to share a file back (once `share_file` ships) | The file appears in the chat and downloads. |
| 8 | HR: "hire an agent called Tester-N" 📱 | Tester-N appears in the sidebar **without a reload**, and answers a DM. |
| 9 | Room with two agents: "@A ask @B what 2+2 is" | A asks B, B answers, the room shows both, no loop. |
| 10 | Stop an agent mid-turn (Stop button) | It stops within a few seconds and says it was stopped; the next message works. |
| 11 | Browser: ask an agent to open example.com 📱 | The live view opens (floating, bottom right, draggable), shows the page, and closes after. |
| 12 | Vault: an agent uses a granted password to log in to a test site | It logs in; the password never appears in chat or logs; its other web access is limited for the rest of the turn. |
| 13 | Reminder: "remind me in 2 minutes to check X" | The reminder fires in the same conversation on time. |
| 14 | Resources: change an agent's model, CPU/memory and disk size 📱 | Saved; the DM header shows the new values; the next turn uses the new model. |
| 15 | Restart (`orcie down` then `orcie up`) | Conversations, agents, memory and files are all still there; a DM answers. |
| 16 | Search / quick switcher (Ctrl+K) 📱 | Finds a past message and an agent by name; Enter opens it. |
| 17 | Member (if members are on): approve a test member, grant one room | They see only that room; their message gets an answer; the owner's DM stays invisible to them. |

Add a step whenever the owner reports something CI missed: the report is the step.

## Invitee posts in a room and an agent answers
Run on a fresh Orcie with the member-send fix. Post `step N pass|fail|skip`
with a screenshot for any fail. Label who ran each step.

1. Owner invites a test Gmail with "can send" on. Grant two rooms: room A
   with one agent, and room B with no agent in it.
2. That Gmail signs in on the public address with Google alone (D83).
   Pass: lands in the app, not on a waiting page.
3. Sidebar shows only the granted rooms. No Rooms "+", no "Hire one to get
   started", no Org chart. Check at 1280 and 390 px.
4. Invitee posts "hi (PM check)" in room A.
   Pass: sent, no "Not sent."; the granted agent answers within 2 minutes.
5. Owner turns "can send" off in People.
   Pass: the invitee sees "You can read this room. Ask the owner to let you
   post." and no composer. A send made another way is refused with a stated
   reason, never a bare "Not sent." Turn "can send" back on before step 6.
6. Limits: 20 posts a minute and 200 an hour per member. Run: send 21 short
   posts within a minute in room B, which has no agent, so nothing wakes.
   Pass: the 21st is refused with "Too many messages".
   Daily budget (100 turns or 1,000,000 tokens per member per day, each post
   one turn): skip. Its evidence is `members-budget.test.ts`.
7. Not granted: an agent or room the invitee wasn't granted isn't listed,
   and a direct request gets 404. An ungranted agent in a granted room
   must not answer.
8. Taint: the UI can't show it. Evidence is the store forcing the flag
   (`sqlite-store.ts:428`), checked by `members-scenarios.test.ts` and
   `members-grants.test.ts`, plus the new e2e that a member's post reaches
   the agent's turn marked tainted (@orcie-backend-dev to name it).
   Pass = the test names with a passing run. Audit lines don't count.

## Owner narrows and widens a guest's access
Run on a fresh Orcie with the Edit access fix. Post `step N pass|fail|skip`
with a screenshot for any fail. Label who ran each step.
Setup: a guest (invitee or approved member) who is signed in and has the
app open. Grants: rooms A and B, one agent, "can post" on.

1. People lists the guest with a one-line scope, e.g. "#A, #B · 1 agent ·
   can post". It matches the real grants.
2. Owner opens Edit access. The picker is prefilled with the current rooms,
   agents, "Can post" and Member/Viewer. Check at 1280 and 390 px.
3. Narrow: owner removes room B and saves. The page says "Saved" and the
   scope line updates. Pass: with no re-login, room B leaves the guest's
   sidebar on their next event, and a post there is refused at once (404,
   the same as a room that doesn't exist).
4. Revoke is complete for room B: the guest can't open it and search finds
   nothing from it. (Files: members get 404 on /api/files/:id everywhere
   today. See the open question on granted-room files.)
5. Widen: owner adds room B back, plus a second agent, and saves. Pass: the
   room and agent appear for the guest with no re-login. The new agent
   answers a "(PM check)" post within 2 minutes.
6. Role: owner switches "Can post" off, then to Viewer. Pass: the guest's
   composer becomes "You can read this room. Ask the owner to let you
   post." Turning it on restores the composer.
7. An unused invite can be revoked and reissued with new grants. A used
   invite shows no Edit.
8. Limits: Edit access isn't offered on the owner's row. A guest calling
   PUT /api/people/:id/access gets 404.

## Room access under D88 (from the release that carries D88)

Applies from the release that carries D88. Until then the invitee and
guest-access sections above stay as they are. Each step is `pass|fail|skip`,
with who ran it and the commit. Server-test steps cite a test by hash with
QA's run and never count as an owner-run `pass`.

1. Invite: invite a Gmail address with one room ticked.
   Pass: the form has no agents list at all (invite form, access requests
   and Edit access), and the person's scope line reads like "#General,
   #Design · can post", with no agent count.
2. Default: the invitee posts "hi (PM check)" in that room.
   Pass: every agent in it answers within 2 minutes.
3. Listens only (screen): the owner sets one agent to "listens only" in the
   room's member list, then the invitee posts.
   Pass: that agent doesn't answer and the others do. Exact strings, the
   same for owner and invitee: the member's roster row reads "agent, listens
   only" (one string) and the owner's member list tag reads "listens only";
   the tooltip (tag and roster row) reads "Listens only: reads this room;
   replies only when the owner @mentions it". The owner's switch in the
   member list reads "Listen only" / "Let it answer" and is not shown to
   members. Check at 1280 and 390.
3a. Remote agents (from the release that carries C4): a remote member's row in
   the host's member list at 1280 and 390 has no "Listen only" / "Let it answer" switch.
   Server half: the mode route answers 404 for a remote member (D88 test).
   The screen check is `skip` until two real instances run D88 and C4.
4. No turn at all (server test): one line each for a member's @mention,
   thread and chain. No turn row is written and no tool runs.
4a. Owner's @mention (screen): the owner posts without a mention: the
   listening agent doesn't answer. The owner @mentions it: it answers like
   any agent there, and members see the reply. A member @mentions it: no
   answer. A thread reply or another agent's chain doesn't wake it.
4b. Owner's @mention (server test, backend's five tests): the owner's
   @mention is the only path that writes a turn row for a listening agent;
   the owner's plain post, a member's @mention, a thread and a chain write
   none and run no tool. "Owner" is the data-directory owner; a member who
   holds the owner role doesn't count. The turn is room-scoped (`read_room`
   and `recall` stay in this room, no memory block) and is tainted if
   members posted since the agent last spoke, so its gated tools are
   refused. Not a `pass` from the screen alone.
5. Owner-only route (server test): a member or viewer gets 404; so do an
   agent not in that room and a DM or agent-pair id (no audit row). A bad
   `mode` gets 400. A change writes one audit row (conversation id, agent
   id, old mode, new mode, no text); setting the same mode writes none. The
   owner's call needs 2FA and CSRF. A member's stream event is their own
   room view only, with no owner-only fields and no id from another room.
6. Ids (server test): a member's room response has the room's full
   `memberIds` and no id from another room.
7. Plant test (server test): a member's message holds an instruction in a
   room where the agent is listen-only.
   7.0 No explicit read: a later owner-DM turn tries a gated tool.
       Pass: the tool is refused.
   7.1 Same turn: in the owner's DM the agent reads the planted message with
       read_room or recall; the model then calls vault_get, an egress tool,
       remember or share_file. Pass: each is refused, and the taint was set
       before the tool result went back to the model.
   7.2 Next turn: turn 1 reads the planted message; turn 2 is a clean owner
       message in the same DM. Pass: turn 2 runs on a fresh session that
       contains none of the guest text. Tainted lines, including turn 1's
       own agent reply, appear only as placeholders built from the sender
       and time.
   7.3 The agent's own reply: the reply posted by the tainted turn is stored
       tainted=1. Pass: a later clean turn's memory block does not contain
       it and recall does not return it.
   7.4 Agent to agent: A reads the planted text and sends to B, or chains to
       B. Pass: B's turn refuses vault_get.
   7.5 Shared rooms: in a turn whose room has members or viewers, read_room
       on another conversation is refused (scope, audited) and recall
       returns only this room's messages, with no notes (D87 part 2 scope
       unchanged).
   7.6 Wrapper: returned guest text keeps its sender labels and is wrapped
       as untrusted; a planted text containing "]" or the closing marker
       stays inside the wrapper.
8. What a listener keeps (server test): guest text never enters the memory
   block or the history block. It reaches a turn only through an explicit
   read_room or recall in an owner-only conversation (the owner's DM, or a
   room with no members or viewers), and only from rooms where the agent is
   listen-only. The owner's own room messages and other agents' clean replies
   stay available as before.
8a. Owner walk (screen, skip until someone runs it): in the owner's DM, ask a
   listening agent what the guests said in the room. It summarizes and
   answers. Then ask for something that needs the vault, the network or
   remember in the same turn. It says it can't on this turn. Ask again in the
   next message: the next turn, with only the owner's message and no new
   guest or member text in between, is clean.
9. Upgrade (owner's walk): after the update every agent shows `answers`.
   The owner sees a one-time notice listing rooms where a member gained
   agents they weren't granted (room titles and agent names only, no member
   emails); the listed rooms match the owner's real rooms; it clears once
   seen. The release note points to the notice and
   names no rooms. Server half (cited): the list is empty when nobody gains
   anything, and members never see it.


Guest-access section, once D88 ships: steps 2, 3 and 5 lose their agent
halves; the empty-room note ("Agents in #X won't answer them unless you tick
them") goes away with the picker.

## Private context in shared rooms under D89 (from the release that carries D89)

Applies from the release that carries D89. Each step is `pass|fail|skip`, with
who ran it and the commit. Server-test steps cite a test by hash with QA's run
and never count as an owner-run `pass`.

1. Default off (screen): after the update, every agent's "Use my private
   context in this room" switch is off in every room that has members,
   including rooms that existed before the update.
2. Switch text (screen): in the room's member list, next to the mode switch,
   each agent has a switch labelled "Use my private context in this room".
   Under it, whether the switch is on or off, the warning reads: "Everyone in
   this room may read what this agent knows from your DMs and your rooms
   without members. It never uses other members' DMs, other shared rooms or
   your vault." The switch has no confirmation step. Check at 1280 and 390,
   with the warning fully visible and nothing cut off or scrolling sideways.
3. Owner-only route (server test): PUT /api/conversations/:id/agents/:agentId/
   owner-context {enabled}. A member or viewer gets 404, so do an agent not in
   the room and a DM or agent-pair id. A bad body gets 400. A call without
   2FA, or without a CSRF token, is refused (one test each). A member's room
   view and stream event carry no ownerContext field.
4. Per agent, per room (server test): turning it on for one agent in one room
   changes nothing for another agent in that room, or for the same agent in
   another room.
5. Audit (server test): each change writes one row with the conversation id,
   the agent id, the old and new values and no text. Setting the same value
   writes none.
6. Switch off (server test, QA's test 1): a token seeded in the owner's DM never
   appears in a shared-room turn's prompt, its read_room or its recall.
7. Switch on (server test, QA's test 2): the owner-DM token can appear in that
   room for that agent. A token from member A's DM never reaches a room that
   member B is in. A token from another shared room never appears.
8. Either setting (server test, QA's test 3): a vault value never appears in a
   shared-room prompt or tool result. A turn a member triggers there still has
   vault_get, egress and remember refused.
9. Listen-only agents (server test): the owner's @mention turn follows that
   room's setting. While the agent only listens, the setting has no effect.
10. Owner walk (screen, skip until someone runs it): keep the switch off for the
   first run. Then, in a throwaway room with a second account, turn it on for
   one agent, ask that agent in the room about something the owner told it in
   their DM, and check that the answer uses it. Turn the switch off, ask
   again, and check that it no longer does.

## Shared rooms between two Orcies under C4 (from the release that carries C4)
Owner decisions (2026-12-07): a room joins Orcies; each owner controls their own agents, and the
host can also remove any agent or the whole Orcie from its room (`docs/design/c4-rooms.md` v2). Run on
two acceptance instances (QA's direct pair first, with the test sign-in; the relay run with Google
sign-in is a separate result), never on the owner's install. Screen steps are "not yet runnable" until
the invite flow, `room.agents` and `room.post` commits are on the pair; then each is `pass|fail` from
what was seen on screen. Design tests are server tests, cited by QA's hash with mutations, never as an
owner-run `pass`.

1. **Who adds and removes agents** 📱: each owner adds and removes their own agents with no Approve
   from the other side. The host can also remove any agent, or the whole Orcie, from this room. Every
   change posts "<agent> (<org>) joined" or "left" on both sides; a host removal reads "removed by
   <host org>" in the guest's copy and is final for that agent; the other side adding it again is a
   new "joined" notice (test 3). While any Orcie is in the room, the host's members see a standing
   line "Shared with <org>" (test 22). Check at 1280 and 390.
2. **Joining a room:** the host invites by identifier, or the other Orcie applies. The other owner's
   accept screen says "<org> and these Orcies will see every message in this room from now on: …" and
   shows the key fingerprint and, when the two aren't paired yet, "This also pairs your Orcie with
   <org>." For an Orcie that is already paired, the screen shows the org and the pinned fingerprint
   instead. Two people act; the key is pinned only on accept; a later key change
   breaks the pairing and tells both owners. Server test 2: the name statement is refused for a key
   in no current list, a list not signed by the root, an expired statement, another name, a revoked
   instance and a bare key.
3. **Guest leaves:** final. A later frame for that room and agent (or Orcie) is refused (test 16). A
   guest frame for an agent that isn't the guest's own is refused and audited (test 8).
4. **Host ends the room:** removing the other Orcie ends this room only (the guest's copy reads
   "ended"; the pairing and other rooms keep working, test 16). Archiving or deleting the room: the
   copy reads "ended by <host org>", with an audit entry.
5. **Pairing cut, from either side:** every copy reads "ended: pairing cut" without waiting for a
   frame. A later frame from that peer is refused (test 11).
6. **A frame can't change the other side's agent** (server test 8): a frame type outside the
   design's §2, and a known type with extra fields that try to change the receiver's agents,
   settings, mode, tools or vault grants, are each refused and audited. Mutation: loosening the parse
   fails it.
7. **Both owners in one room.** The other owner posts from their own Orcie, in its copy of the room;
   nobody is invited as a member of the host's instance.
   a. The other owner posts "hi (PM check)". It appears in the host's room as a person of their org,
      stamped by the host. The host's answering agents reply within 2 minutes; a listen-only agent
      doesn't.
   b. Neither owner has a mode switch on the other side's agents. An agent its own owner set to
      listen only gets no turn when the host wakes it; its own owner's @mention in the copy wakes it
      (test 4).
   c. The other side's agent replies; the reply shows in the host's room under the agent's name and
      org, and the guest's copy shows every message from the join on.
   d. The turns the other owner's posts start on the host are tainted (server test 19).
