# #184: the sign-in page on the home-network address

[automapal-orcie-frontend] The built web app (`apps/web/dist` from `fe/184-lan-cloud-signin-web`) in headless Chromium at
https://alpha.lan.orcie.automapal.com:7822/. Only `/api/auth/methods` is stubbed, and every other API call answers 401 (signed out):

- `signin-https-cloud-*`: `{ google: true, lan: true }`, what the server answers on the https listener when the cloud is there.
  Shows Google, the email and password box, and the owner's `sudo orcie lan link` card.
- `signin-plain-http-*`: `{ google: false, lan: true }`, the plain listener (or https without the cloud). Shows the one link card, as before.

Each comes in en and zh-CN, light and dark, at 1280 and 390 px. The fonts are Linux ones (DejaVu, Noto CJK), not the Mac's.
`tools/shots.mjs <dist> <outdir>` makes them again.
