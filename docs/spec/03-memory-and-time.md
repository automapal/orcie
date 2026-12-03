# 03 Memory, promises, reminders, files in conversation

## 1. Two kinds of memory
- **Short-term:** one AI session per (agent, conversation), resumed on every turn so the agent keeps the thread of that conversation.
- **Long-term:** spans all the agent's conversations; described below.

## 2. Long-term memory components
- **Journal:** every message of every conversation the agent takes part in, including its own replies. It is derived from stored history (rebuilt at startup, appended on every post) so it can never drift from the record. **Tainted messages are never journaled.**
- **Notes:** a notes document per agent, written by the agent on purpose. Stored on the host, outside the agent's container.
- **Per-turn memory block** put in front of each turn:
  - the notes and open promises (when the conversation's session is new, or they changed);
  - **possibly related** older messages from other conversations (keyword relevance);
  - **meanwhile** messages from other conversations since this one was last looked at (max 25).
- **Not given to tainted turns:** a turn handling a member's message gets no long-term block, so the owner's private material cannot leak to a member through the agent.

## 3. Agent tools for memory (all scoped to the calling agent's own conversations)
- remember (write a note), recall (search notes and full history), read a room (recent messages of a conversation the agent belongs to).
- promise: add / list / done / cancel commitments the agent made, with due dates; open promises appear in the memory block.
- All of these are refused during a tainted turn.

## 4. Reminders (agent tools)
- An agent can schedule a reminder to itself: after a delay or at a time, with a note. When due, the platform posts a system message into the agent's DM and wakes it with the note.
- Reminders survive restarts. The owner can see and cancel them. Refused during a tainted turn.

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
