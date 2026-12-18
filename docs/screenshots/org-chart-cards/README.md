# Org chart cards on main (after fe's a27a6d26 / #215)

[automapal-orcie-frontend] The lead's ask: every card in a row the same width, long names and titles kept inside the card,
checked at 1280 and 390 px, light and dark, en and zh-CN.

This is already true on main, so this branch changes no code. The shots are evidence for that. `tools/main.tsx` renders the real
`OrgChart` and `styles.css` inside the app's own grid (`.app > .sidebar + main.chat`), with 12 agents: HR, a 70-character name
with no spaces, a two-line role, a Chinese name and role, a team, and 6 levels deep, with Edit and the agent menu on each card.
`tools/shots.mjs` takes the shots in headless Chromium and measures each one:

- ragged: in each `.org ul`, the widest minus the narrowest sibling card. It was 0 px in all 8 runs.
- spill: any name, role or action row whose box goes past its card's edge. There were none in all 8 runs.
- page wider than the window: no, in all 8 runs.

Long text wraps inside the card (`overflow-wrap: anywhere` on the name). Nothing is cut off, so no title tooltip is needed.
Cards in different rows (levels) are each 400 px, so their right edges step out by the indent, as before.
The fonts are Linux ones (DejaVu, Noto CJK).
