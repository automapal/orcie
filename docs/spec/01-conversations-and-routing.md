# 01 Conversations, routing and addressing

## 1. Conversation kinds and identity
- **Owner DM:** the owner and one agent. Owner-only: members never see it (not even a member granted that agent).
- **Room:** a named group of agents and people. Agents are members by membership; people are members by grant.
- **Agent-to-agent DM:** a pair of agents. Owner-only (it can carry owner context, tasks and plans).
- Every conversation has a stable, human-readable address that can be pasted and bookmarked (see 08). Message numbers are per conversation and
  increase by one. Ordering across conversations uses timestamps.
- A conversation records its **origin** when an agent starts it from another conversation, so the recipient knows where to report back.
  The origin is only accepted if the starter takes part in it.

## 2. Messages
Each message stores: conversation, number, sender (owner, member id, agent name, or system), text, time, a hop counter (how many agent
messages in a row), an optional **work log** (the agent's narration and tool calls, shown collapsed), addressing data (who was asked,
who was mentioned), attachments, a taint flag, and an optional parent number (threads, section 6).
- Text limit for members: 8000 characters, text only. Owner may attach files (see 07).
- System messages are platform notices (paused fan-out, budget stop, agent failed, approval expired). They never carry authority.
- Where notices go, and who sees them (v1.1.8): a notice is a stored message and follows its conversation's visibility.
  - Paused fan-out and agent failed are posted in the conversation where they happened, rooms included. Members see that the agent failed, never the error detail.
  - Approval expired is posted only in the owner's direct message with that agent.
  - Budget stop is shown only to the owner. In a conversation a member can read, members see a generic "agent unavailable" notice instead, so budgets stay owner-only (04.3).

## 3. Delivery and turns
- Every agent member of a conversation has its own session for that conversation and a **delivery position** (the last message it has seen).
- A turn delivers all unseen messages from others, batched, in order. Messages arriving during a turn wait for the next turn.
- Each (conversation, agent) pair has one worker: turns for the same pair never overlap; different pairs run in parallel.
- Each turn's prompt starts with a platform-written note saying **why the agent was woken** and where the answer goes, then the
  long-term-memory block (03), then the roster of people present (04), then the messages.
- Every message in the prompt carries the real author tag: the owner appears as `user`; a member appears with name and id; agents by name.
  Member and agent text is neutralized (see 04.7) so it cannot imitate a speaker line.

## 4. Addressing: who is asked, who is only mentioned
- From the **owner**: an agent is asked when its name appears as a whole word (case-insensitive), as `@name`, or as "name," / "name:" at the start. Names that are ordinary words can cause unintended asks, so a conversation can be set to "ask only with @" (default off), and HR should avoid agent names that are common English words. A message naming no agent
  is heard by every agent member of that conversation.
- From **agents**: only an explicit `@name` or a leading "name," / "name:" asks. Other mentions are "in passing". `@here`, "everyone", "each of you" ask all members.
- Stored on the message as the asked list and the mentioned list.
- **Who is woken:** an owner message naming agents wakes only them; unaddressed owner messages wake all members; an agent message wakes only the agents it asks.
  The rest see the message on their next turn.
- Agents may reply with a reserved word meaning "nothing to add" (suggested: `NO_REPLY`); the platform drops it. A reply in a room is an **acknowledgement** (dropped) if the agent was not directly asked, did no tool work in the turn, and the reply, stripped of punctuation and emoji, is at most five words drawn from a configurable list (for example: ok, okay, thanks, thank you, got it, noted, will do, sounds good, agreed).
- **Draft revision (rooms):** if new messages arrive while an agent is composing, the draft is held and the agent is given a second pass with the draft and the new messages. Whatever the second pass produces is final: if it replies "nothing to add", the draft is discarded.
- Rooms are always parallel (no sequential mode).

## 5. Loop guard
Count consecutive agent messages without a human in between. A message from any person (owner or member) counts as human and resets the count; system notices neither count nor reset. An owner DM can reach 25 because one agent may post several messages, follow-ups and tool-driven posts in a row. At **12** in a room, **10** in an agent-to-agent DM, **25** in an owner DM,
pause automatic fan-out, post a visible notice, and resume when a human posts. The count is computed from stored history (survives restarts).
Synchronous agent-to-agent exchanges obey it too.

## 6. Reply threads (one level)
- A reply stores the number of its top-level message in the same conversation. A reply to a reply attaches to the same top-level message.
  A parent that is not in that conversation is refused (404) and nothing is stored.
- Reading: the conversation view gives each top-level message a reply count and last-reply time; a thread view returns parent and replies;
  a "top only" listing hides replies. Live events for a reply carry the parent and the updated count.
- Replies do not change a conversation's unread count, count or "last message".
- Visibility follows the conversation's own rule; no grant means 404 for the thread too.
- Agents see a reply line showing the parent's number, its author and text, marked untrusted, on one line (600 characters). A member-written parent taints the turn.
- **Reply routing:** an agent's reply to unseen messages is posted in the thread of the last unseen message; if that message was in a thread, the answer lands there.

## 7. Cross-conversation messaging (agent tools)
- **Send (async):** to the owner, a room, or an agent. Fire and forget.
- **DM and wait:** to an agent, wait for its answer. The recipient is reminded to report back to the origin.
- A message sent while tainted is itself tainted (04.5).

## 7b. Rooms: lifecycle
- Created by the owner or the HR agent. Rooms can be renamed and archived; each has a stable internal id and its address uses that id, so renames never break links. Deleting a room deletes its messages, its memory-journal entries and its search-index entries (audit rows remain).
- Messages cannot be edited or individually deleted in v1.
- Agent-to-agent DMs are created when agents message each other. The owner sees them in a separate "Agent chats" sidebar section and may post in them. They do not count toward the owner's unread total.

## 8. Search and unread
- Full-text search over every message the viewer may see; results link to the message. Keyboard shortcut in the UI.
- Unread counts are per viewer: the owner counts everything not from the owner or system; a member counts everything except their own messages and system notices.
- Sidebar order, last-message preview, typing indicators ("agent is working"), and live updates via a push stream filtered per viewer.

## 9. Stop and cancel
The owner can Stop an agent: its running turn is cancelled, its queue cleared, nothing is posted from the cancelled turn. A restart or stop never loses stored messages.

## 10. Acceptance (examples; full list in 10)
- Two agents in one room, owner asks one by name: only that agent replies; the other sees the exchange next turn.
- An agent chain of 12 messages in a room without the owner pauses with a visible notice and resumes on the owner's next message.
- A reply posted inside a thread does not change the room's unread count.
