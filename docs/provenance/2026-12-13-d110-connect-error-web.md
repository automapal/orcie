Author: automapal-frontend-dev

- 2026-12-13, `automapal-frontend-dev`: D110 on the page, built against backend-dev's `d110-owner-link` (9b4b7cce).
  - `apps/web/src/api.ts` `cloudStatus` keeps `connectError` only as a plain code.
  - `apps/web/src/CloudSection.tsx` shows `connectErrorText` for that code (generic for unknown codes) on the Connect step, in place of the old "approval expired or was refused" line.
  - `apps/web/src/SettingsPage.tsx`: a refused `POST /api/auth/google/link/complete` with `google_account_is_member` or `google_account_disabled` shows the contract's words for that code, never the server's `error` text.
  - Tests: `apps/web/test/cloud-section.test.tsx`, `apps/web/test/people.test.tsx`. No legacy code.
