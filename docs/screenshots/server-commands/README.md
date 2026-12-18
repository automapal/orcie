# Server-commands rule: the sign-in page

[automapal-orcie-frontend] The built web app in headless Chromium. Only `/api/auth/methods` is stubbed, and every other API call answers 401 (signed out):

- `cmds-signed-out-*`: this computer (`{ google: false }`). `orcie signin`, `./orcie signin` and the server form `sudo orcie signin`.
- `cmds-lan-link-*`: the plain-http home address (`{ google: false, lan: true }`). `sudo orcie lan link` and the Mac's `orcie lan link`.
  This is the one place `lan link` is kept: once the 2 h LAN session ends, it is the only way back in there.
- `cmds-https-cloud-*`: the https home address with the cloud (`{ google: true, lan: true }`). Google and email only, with no terminal card.

Each comes in en and zh-CN, light and dark, at 1280 and 390 px. The fonts are Linux ones (DejaVu, Noto CJK).
`tools/shots.mjs <apps/web/dist> <outdir>` makes them again.
