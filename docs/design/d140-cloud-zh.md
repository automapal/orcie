# D140 (cloud): the cloud's pages in Simplified Chinese

Author: automapal-backend-dev

The pages the cloud itself serves are shown in Simplified Chinese when the browser asks for it, and in English otherwise:
/signin (the Google-or-email choice), /signin/email and its script's messages, the /auth/email/action pages the verify and
reset emails link to, /signin/confirm, the /approve pages for registering an Orcie or its address, and /link. The
invite and mailbox routes are JSON APIs with error codes, with no text for people, so there is nothing to translate there.
The instance's own web app is translated separately.

- **Choice:** `langOf` (packages/cloud/src/i18n.ts) reads Accept-Language in the browser's order (q, then position) and
  takes the first language the cloud has. zh, zh-CN, zh-SG, zh-MY and zh-Hans* get zh-CN. Traditional tags (zh-TW, zh-HK,
  zh-MO, zh-Hant) are passed over to the next preference, so nobody gets a script they didn't ask for. Anything else gets
  English. The pages send `Vary: Accept-Language` (they are `no-store` anyway).
- **Text:** `ZH` maps each English text to its Chinese. A text with no entry shows in English, and a test checks that every
  text web.ts passes has an entry with the same `{slots}`. Values from a request or the registry (an email address, the
  Orcie's address, a key fingerprint) are escaped first, then fill the slots.
- **The email page's script** carries both message tables and picks one by the page's `lang`, so there is still a single
  script, under a single hash in the CSP.
- **The emails:** the cloud's sendOobCode calls send `X-Firebase-Locale` in the page's language, so Identity Platform
  picks that template. For a template we changed (the action URL points at the cloud, D139(a)), the console needs a zh-CN
  version with the same action URL. Without one, Google sends the English template.
