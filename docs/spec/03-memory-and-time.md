# 03 Memory, promises, reminders, files in conversation

## 1. Two kinds of memory
- **Short-term:** one AI session per (agent, conversation), resumed on every turn so the agent keeps the thread of that conversation. This holds for every agent kind and every provider: each direct message and each room the agent is in is its own session. For a connected agent the platform maps each (agent, conversation) to its own session or thread on the third party's side, and never reuses one across conversations.
- **Long-term:** spans all the agent's conversations; described below.

## 2. Long-term memory components
- **Journal:** every message of every conversation the agent takes part in, including its own replies. It is derived from stored history (rebuilt at startup, appended on every post) so it can never drift from the record. **Tainted messages are never journaled.**
- **Notes:** a notes document per agent, written by the agent on purpose. Stored where the agent cannot edit them except through the memory tool.
- **Per-turn memory block** put in front of each turn:
  - the notes and open promises (when the conversation's session is new, or they changed);
  - **possibly related** older messages from other conversations (keyword relevance);
  - **meanwhile** messages from other conversations since this one was last looked at (max 25).
- **Connected agents:** their journal holds only conversations they took part in; their memory block never draws on conversations they are not in, because the block leaves the machine. They cannot call remember (no platform tools, and their turns are tainted), so their notes are only what the owner writes; the platform derives the rest of the block from the record.
- **Shared rooms get no private memory:** a turn in any conversation that someone other than the owner can read gets no memory block drawn from owner-only conversations, and recall there is limited to that conversation.
- **Not given to tainted turns:** a turn handling a member's message gets no long-term block, so the owner's private material cannot leak to a member through the agent.

## 3. Agent tools for memory (all scoped to the calling agent's own conversations)
- remember (write a note), recall (search notes and full history), read a room (recent messages of a conversation the agent belongs to).
- promise: add / list / done / cancel commitments the agent made, with due dates; open promises appear in the memory block.
- All of these are refused during a tainted turn.

## 4. Reminders (agent tools)
- An agent can schedule a reminder to itself: after a delay or at a time, with a note. When due, the platform posts a system message into the agent's DM and wakes it with the note.
- Times are stored in UTC; display and natural-language times use the owner's timezone setting. When a reminder fires for an agent above autonomy "off" it also creates a task with source "reminder". Reminders survive restarts. The owner can see and cancel them. Refused during a tainted turn.

## 5. Files in conversations
- The owner can attach files (size limit 25 MB per upload). Members: text only.
- Stored on the host. Downloads are served as forced attachments (images inline only), with content-type sniffing disabled and a sandboxing content policy.
- Uploaded names are reduced to a base name. Agents can fetch files attached in conversations they are in and share their own files into the current conversation. Sharing is refused during a tainted turn.

## 6. Search
- Full-text index over all messages. Visibility rules apply to every result. Also reachable from the CLI.

## 7. Retention
- History is kept until the owner deletes a conversation. Laying off an agent keeps its history.
- A retired agent's notes move to a retired area, not deleted.

## 8. Acceptance (examples)
- Tell agent A something in a DM; ask it about that later in a room: it knows (memory block).
- A member message in a room is never recalled in the owner's later DM.
- A promise with a due date shows up in the next turn's block until marked done.
