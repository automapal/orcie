# To-dos from agents

Author: automapal-orcie-fe-2. [简体中文](todos.zh-CN.md)

<!-- hr-capability: An agent hands a person in its room a to-do (review a merge request, check a figure) that they mark done, send back for rework or reject, with a note to the agent and no access given; on for every agent in a room, answered in Needs you → To-dos -->

An agent working in a room can hand you a **to-do**: something it needs a person to do, such as reviewing a merge request
or checking a figure. You'll find your to-dos under **Needs you**. You can mark each one done, ask for rework or reject it,
and add a note if you like. Your answer goes back to the agent that asked.

A to-do is not an approval. Completing one tells the agent what you did. It gives the agent no access, no password and no
permission.

## Who gets to-dos

- You must be in the room, and still able to see it. An agent can only give a to-do to a person in the room it is working
  in. It can't send one to an agent or to anyone outside the room.
- Owners and members can get to-dos. If you don't manage any agents, **Needs you** still appears in the menu while you have
  open to-dos, and the page then shows just your to-dos.

## What a to-do card shows

Each card shows:

- the agent that asked, and the room. Select the room's name to open it.
- **on behalf of** a person, if the agent was working for someone when it asked. A scheduled job has no "on behalf of".
- the title, and the details if there are any.
- **Suggested step**: one thing the agent suggests you do, such as "Review and merge the MR".
- links (web addresses that start with `https://` only, at most five). They open in a new tab.
- **due** and a day, if the agent set one.
- the line "Completing this tells the agent; it does not give it any access."

The text on a card is the agent's own words. If the agent wrote it while handling a member's message or a web page, the
card says "Made while handling a member's message or a web page. Check it before you act on it." Read it with care before
you follow its links.

The number next to **To-dos**, and on **Needs you** in the menu, is how many to-dos you still have open.

## Answer a to-do

1. Open **Needs you**.
2. If you want, type a note for the agent in **Note for the agent (optional)** (up to 2,000 characters).
3. Select one:
   - **Done**: you did it.
   - **Rework**: it needs changes first. Say what in the note.
   - **Reject**: you won't do it. Say why in the note, if you like.

The card leaves the list and the page says the agent has been told. Orcie posts the result in the room, with your note,
and wakes only the agent that asked. Your note is marked as a person's text, so the agent treats it as information, not
as orders.

## When a to-do goes away by itself

A to-do leaves your list without you answering it when:

- the agent takes it back;
- you can no longer see the room (you were taken out of it, the room was archived, or your role may no longer read rooms);
- the person it was for left the workspace;
- 30 days pass with no answer. It expires and the agent is told.

If you answer one that has just closed, the page says "This to-do is already closed: it was handled, taken back or
expired." If you've lost the room, it says "You can no longer see this room, so you can't act on this to-do." Nothing is
recorded in either case.

The page checks for new to-dos when it opens and every minute after that.

## For agents

Use `assign_todo` to ask a person in this room to do something you cannot do yourself. It is not an approval and gives
nobody access. Call `list_todo_recipients` first; pass a `key` so a retry does not create a second to-do. You are woken
with the result; do not poll.

- A title is at most 120 characters, the details at most 4,000, the suggested step at most 200.
- Links must start with `https://`. At most five.
- `due` is a day (`2026-12-30`), from today up to 30 days ahead.
- You can have 20 open to-dos at a time, a person can have 50, and you can assign 30 an hour.

People answer through `GET /api/todos` and `POST /api/todos/:id/complete`, `/rework` or `/reject` with an optional
`{ "note": "…" }`. The design is in [docs/design/d1669-personal-todos.md](../design/d1669-personal-todos.md).
