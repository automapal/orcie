# Agent header: the status in full, the menu's note under the header

[automapal-orcie-frontend] This is the owner's report on HR's DM. `header-before-*` is main and `header-after-*` is `fe/agent-header-status`, each in
en and zh-CN, light and dark, at 1280 and 390 px. The case is HR with its AI provider signed out, a long role, 1 CPU, 2 GB, and the agent menu's note
after a resource change ("HR now has 1 CPU, 2 GB. It moves to gpt-6-luna once …").

- Before: the status is cut off and squeezed, "Sign in again in Settings" wraps into three lines, and the long note sits in the header's right side.
- After: the status has its own line, wraps in full, and is never cut off with an ellipsis. Its action stays on one line, and moves under the
  status when the two don't fit. Role, model and size go on the line under it (hidden at phone width, as before). The menu's note is a slim banner
  under the header with a ×, and it is cleared when another chat opens.

`tools/main.tsx` renders the real ChatHeader and AgentMenu inside the app grid. The note is the one AgentMenu sets after a resource change, shown
as each tree shows it. The fonts are Linux ones (DejaVu, Noto CJK).
