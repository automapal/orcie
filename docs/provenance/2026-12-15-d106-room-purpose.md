# Provenance: d106-room-purpose

Author: automapal-backend-dev

- 2026-12-15, `automapal-backend-dev`: the GAPS row "D106 room purpose line" (assigned by the commander). Written for this repo.
  - Contract: `ConversationView.purpose?` (rooms; absent means none), `UpdateRoomBody.purpose?`, `ROOM_PURPOSE_MAX` (200) and `ROOM_PURPOSE_BAD` (control characters, line and paragraph separators, bidi marks, as for a title).
  - `parseUpdateRoom`: `purpose` joins the closed body; trimmed; `""` clears; over 200 characters after trimming, or any refused character, is 400. Refused, never cut or collapsed.
  - Store: `conversations.purpose` (NULL is none), set by `updateRoom`, on the room's view; `memory.rooms` returns it.
  - `roomLines` (the turn's room list and `list_rooms`): `; purpose "<text>"` after the agents, flattened, capped, tags neutralised and quotes escaped, so it stays quoted data on one line. Not sent to other Orcies.
  - Tests: `packages/server/test/d106-room-purpose.test.ts`.
