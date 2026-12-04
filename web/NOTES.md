# Old Orcie web UI: reference bundle for U1 to U5 (D38)

Files: index.html (markup, dialogs, inline SVG icon sprite), app.css (tokens, light/dark theme, layout), app.js (all UI logic, one file).
Left out: vendor/ (a QR library) and novnc/ (third-party, MPL-2.0); icons.

Where to look:
- Sidebar sections and the small + on Rooms/Agents: app.js `section(...)` around the nav render (search "section(\"rooms\"").
- Room header member stack and the "Agents (N)" add/remove checklist: app.js around "relpop" and `/rooms/.../members`.
- Create-room dialog with reply mode: index.html `roomDlg`, app.js `openRoomDlg` and the roomForm submit.
- Org chart: app.js `renderOrg`, index.html `orgDlg`, styles `.onode` in app.css.
- Theme tokens and light/dark: top of app.css (custom properties) and the theme button in app.js.
- Avatars and hue per name: app.js `av(...)` and `hue(...)`.

What to change, not copy as is:
- It sets inline styles (`style="--h:…"`, `style.setProperty`); our CSP forbids them. Use the hue classes we already have.
- It builds HTML strings with innerHTML plus an `esc` helper; ours is React with text rendering only.
- Routes and shapes differ: use our proto contract and spec 08 §1.2 test ids.
- The live browser view (noVNC) is not in this bundle; B3 builds its own.
