Author: automapal-frontend-dev

- 2026-12-13, `automapal-frontend-dev`: D111 web side, built against backend-dev's `d111-dup-names` (d45033f6).
  - `apps/web/src/dupNames.ts`: names compared as the server compares them (`nameKey`), the clash set, the @ entry for another Orcie's agent (`@name@<org>` only on a clash), and the label for our own agents' posts.
  - `apps/web/src/App.tsx`: in the owner's view of a shared room, other Orcies' agents are added to the @ list (from `remoteMembers` on the host; on a guest's mirror, from the host's agents seen posting). In a room with a clash, our agents' posts show `selfOrg`.
  - `apps/web/src/mentions.ts`, `MessageBox.tsx`: a Mentionable can insert other text than its name.
  - `apps/web/src/MessageItem.tsx`, `MessagePane.tsx`: `post-own-org` beside our agent's name.
  - Tests: `apps/web/test/d111-dup-names.test.tsx`. No legacy code.
