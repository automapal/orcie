# D137: email and password accounts

Author: automapal-backend-dev-2. Status: design for QA review (no code yet). Spec: the D137 row in docs/ARCHITECTURE.md; this file
only fills in what the row leaves open. Anything beyond the row is marked **owner decision** with a suggested default.

Two separate halves, no shared code path: (a) the cloud (`orcie.automapal.com`) accepts accounts made with Identity Platform, and
(b) the owner's own Orcie accepts the owner's email and password, always with two-step.

## (a) The cloud

### What the cloud does and does not touch

> **Changed by D139(a) (China readiness, automapal-backend-dev):** Google is blocked in China, so the browser no longer calls
> Identity Toolkit. The page posts to `POST /auth/email` on the cloud, and the cloud makes the Identity Toolkit calls itself
> (`packages/cloud/src/idp-api.ts`). The password now passes **through** the cloud once, in transit to Google; it is never stored,
> logged or returned. The cloud still checks the ID token Google returns exactly as below. See "D139(a)" at the end of this doc.

- ~~The password goes from the browser to Google only~~ (replaced by D139(a) above). The cloud checks an Identity Platform **ID
  token** that it got from Google itself. Nothing in the cloud stores or logs a password.
- Verification and reset mails are Google's (`accounts:sendOobCode`); the cloud sends no mail.
- The web API key (restricted by the commander to Identity Toolkit and the `orcie.automapal.com` referrer) is read from cloud config
  (`ORCIE_CLOUD_IDP_API_KEY`), the project id from `ORCIE_CLOUD_IDP_PROJECT`. Neither is committed; the key is fetched at deploy with
  `gcloud services api-keys get-key-string`. The key is *public by design* once a page embeds it (that is why it is referrer
  restricted); it is still never in the repo, a log or a test fixture (tests use a fake key string).
- With either unset the whole email path is off: the pages 404 and the sign-in page shows only Google.

### Token check (`packages/cloud/src/idp.ts`, pure, like `checkIdToken`)

`checkIdpToken(token, {keys, project, nowS})` returns `{uid, email, name?}` only if all hold, else `undefined` (one answer for every failure):

1. three parts, header `alg` exactly `RS256` and a `kid` in the key set (no `none`, no `HS*`, no key from the token itself);
2. RS256 signature against Google's published securetoken keys, fetched from
   `https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com`, cached for an hour, no redirects, a
   refetch on an unknown `kid` at most once a minute;
3. `iss === https://securetoken.google.com/<project>` and `aud === <project>` (exact strings, `aud` not an array);
4. `exp` in the future, `iat` not in the future, both with 30 s drift; `auth_time` not in the future and **no older than 5 minutes**
   (the person must have just typed the password; a stolen old token is useless);
5. `sub` is a non-empty string of 1 to 128 characters and equals `user_id`;
6. `email` is a string, at most 254 characters, and `email_verified === true`;
7. `firebase.sign_in_provider === "password"`. Any other provider (Google, anonymous, phone, custom) is refused: this path is for
   email accounts only, so an Identity Platform project that later enabled Google could never log a Google user in through it.

Replay: a token is accepted once. Its SHA-256 is kept in memory until it would have expired (`exp`), so the same token posted twice
gets the second refused.

### Identity: keyed by user id, never by email

- `ownerOf` gains a second form: `idp:<uid>` next to `google:<sub>`. `instances.owner` holds one or the other. Nothing ever compares
  an `idp:` owner with a `google:` owner or with an email string; **two accounts with the same email are two owners** (and a Google
  account is never joined to an email account because the emails match).
- `instanceSub(secret, subject, instanceId)` already hashes a subject string; it gets `idp:<uid>` so an email account and a Google
  account never produce the same per-instance `sub`.
- The assertion the cloud signs for an instance carries `email`, `email_verified: true` (only ever true here) and the per-instance
  `sub`, exactly as for Google; a new claim `idp: "password"` says which kind (the Orcie shows "signed in with email").
- `ORCIE_CLOUD_ADMIN_SUB` stays a Google sub (the admin page is Google-only; an email account can never be admin).

### Pages and routes (cloud)

Same flow machinery as the Google sign-in (flow id in the `__Host-` cookie, 10 minute flow, single use, CSRF on every post). The
person picks "Sign in with email" on the page the Orcie sent them to (`/signin?...`), which today goes straight to Google.

| Route | What |
|---|---|
| `GET /signin/email?flow=` | the form: email, password, "Create account", "Forgot password". Inline script only (below). |
| `POST /auth/email/complete {idToken}` | the browser hands the token it got from Google. Same-origin, flow cookie and CSRF token required. The cloud checks the token, binds `who` to the flow and continues exactly as `/auth/google/callback` does (the public-name confirmation page, then the one-time code). |

- **CSP:** these two pages only get `script-src 'sha256-<hash of the one inline script>'` and
  `connect-src https://identitytoolkit.googleapis.com https://securetoken.googleapis.com`; every other cloud page keeps
  `default-src 'none'`. No `unsafe-inline` for scripts, no external script, no third-party SDK: the script is ~60 lines of `fetch` to
  `accounts:signInWithPassword`, `accounts:signUp`, `accounts:sendOobCode`. A test fails if any other page's CSP allows a script or a
  connect target.
- **Verification:** a new account gets Google's verification mail. Until `email_verified` is true the token is refused at step 6, the
  page says "check your email, then sign in again", and no account row exists at the cloud. So an unverified address can never link
  an Orcie or reach anything beyond Google's own sign-in (the row's rule). Resending is the page asking Google again, throttled by
  Google and by our per-address flow limit.
- **Reset:** "Forgot password" posts `PASSWORD_RESET` to Google; the page always answers "if that address has an account, a mail is on
  its way" (Google's enumeration protection must be on; the commander's project has it, and a deploy check reads the project setting).
- **Account enumeration:** sign-in failures from Google are shown as one message ("email or password is wrong"); the cloud itself has
  no endpoint that tells whether an email exists.
- **Rate limits:** the existing per-address flow cap (20) and the unauthenticated budget apply; Google enforces its own per-account and
  per-IP limits on the password endpoints. We add nothing that stores failures by email (no email at rest for failures).
- **Not in this PR:** MFA through Identity Platform, email change, account deletion UI (an email account is deleted in Google; a
  `DELETE /api/v1/account` follow-up is listed for the owner), reCAPTCHA enterprise.

### Personal data

New data stored: only the Identity Platform **uid**, as `idp:<uid>` in `instances.owner`, and only when someone registers an Orcie
they own. **Never the email address**, exactly as for Google today (the registry has no email column, and `site/privacy.html` already
promises the cloud keeps the Google account ID only). The email goes to the Orcie being signed in to inside the same signed,
short-lived assertion as for Google, and is not kept. (Corrected by automapal-backend-dev in cloud slice 2; the lead's row fix is
`fcfb73a0`.) D135's tables (`activity_days` and the rest) stay email-free; a test asserts no D135 table has an email or uid column.
The privacy page gets one owner-approved line **in the same PR**; the draft, posted in #automapal for the owner:
"Email sign-in: if you sign in with an email address and password, Google (Identity Platform) holds your password and sends the
verification and reset emails. We never receive your password. As with Google sign-in, the cloud stores only your account ID, and
only when you register a Mac you own. It never stores your email address, and it sends your email to the Mac you sign in to only in
the same signed, short-lived message." The owner's OK on that line gates the merge and the deploy, like the D135 sentence.

### Cloud slices

1. `idp.ts`: `checkIdpToken`, the key cache, the replay set; unit tests with a locally generated key pair for every check above, one
   mutation per check (wrong alg, wrong iss, wrong aud, expired, old `auth_time`, unverified, wrong provider, replay).
2. `/signin/email`, `/auth/email/complete`, the CSP, `ownerOf` and the `idp:` subject, privacy line. Tests: a full flow against a fake
   Identity Toolkit; the page's CSP; an `idp:` owner can't register an instance owned by `google:` with the same email; the password
   string appears in no cloud log, response or db row (the page script is the only thing that holds it).
3. Deploy notes (the commander's): config, the key, the project check.

## (b) The owner's own Orcie

Today `POST /api/auth/password` refuses the first owner on purpose (`person.id !== OWNER_ID`), and D109 password members need no
second factor. For the owner both change: the owner may have a password, and it **always** asks for the two-step code.

- **Setting it:** `PUT /api/owner/password {email, password}` (first owner only, session with **passed two-step**, so two-step must be
  enrolled first). Same rules as D109: 12 to 256 characters, common-password list, scrypt N=2^17 r=8 p=1 with a 16-byte salt, the
  email is only a login name (lower-cased, unique among all people, never verified or mailed). Audited `owner.password_set` (no value).
  Refused over the home network (`needs_encrypted_connection`; the route is in the LAN secret class, with `POST /api/auth/password`
  which already is) and works on the local address and the public address (HTTPS).
- **Two-step must be enrolled, every time (QA on 55e2e70d):** the owner gate only asks for the code while two-step is enrolled, so a
  password sign-in is **refused whenever the owner has no two-step enrolled**: 403 `2fa_setup_required`, no session, and the stored
  password is kept. Resetting two-step (`POST /api/2fa/reset` or the CLI) therefore never turns the password into a one-factor
  sign-in; the owner signs in with Google or `orcie signin`, enrols again, and the password works again. A test resets two-step and
  checks that a password sign-in gets no session (and that it works again after re-enrolling).
- **Signing in:** `POST /api/auth/password` accepts the owner's email. The answer for a wrong email, a wrong password and an unknown
  email stays identical (same 401 `bad_credentials`, same work: the dummy hash). After a right password the session is created with
  `passed=false` and the answer is `{secondFactor: "verify"}`; **every route except the session, sign-out and `/api/2fa/*` answers
  `2fa_required` until the code is accepted**, on every address including this computer (the owner case in the existing gate, not the
  member's `passwordNeedsSecondFactor`). Co-owners (D115) already behave this way.
- **Lockout, temporary with backoff, never permanent** (the lead's default): the D109 email lock is 5 failures in 15 minutes ->
  locked 15 minutes; for the owner's email each further lock doubles (15, 30, 60 minutes, capped at 24 hours) and the step resets
  after a successful sign-in or 24 hours without a lock. The per-address block (20 an hour) stays. The two-step code shares the cap:
  a wrong code counts as a failure of the same email, and D107's listener-wide cap (30 failures in 15 minutes locks the **Tailscale**
  listener's sign-in; the message names the end time and says this computer and the cloud address still work) counts password
  failures too once D107 lands. **A lock never blocks this computer's own sign-in link** (`orcie signin`), so the owner can never be
  locked out of their own machine; a test checks it (as D107 requires for Tailscale).
- **Reset:** only from the CLI on that machine: `orcie owner-password reset` (service token, local request) removes the stored
  password hash and the email login name, ends every session of the owner that came in by password, and prints that the owner can
  sign in with Google or `orcie signin` and set a new one. There is no mail and no reset link; a reset over the web does not exist.
  Audited `owner.password_reset`.
- **Changing it:** `PUT /api/me/password` (D109) is extended to the owner. It needs the **current password** (as D109 members do) and a
  passed two-step; the first password is set with `PUT /api/owner/password`, which needs the passed two-step only (there is no
  current password yet). **`PUT /api/owner/password` is refused once a password exists: 409 `already_set`** (QA on 5c5e584b), so a session
  that passed two-step can never replace the password without the current one; a test sets it twice and checks the second gets 409 and
  the first password still signs in.
- **Google stays:** Google sign-in remains available. **Owner decision** (suggested default, the lead's): Google stays on unless the
  owner turns it off; turning it off is only from the CLI (`orcie signin google off|on`), refused unless the owner has a password,
  two-step enrolled and a password sign-in already used once (so nobody locks themselves out), and the one-time local link always
  keeps working.
- **Audit rows:** `owner.password_set`, `owner.password_reset`, `password.signin_failed` (the existing, no email), `person.signed_in`
  (existing, now also for the owner), `password.owner_locked` with the lock's end time.
- **Public address:** an owner password sign-in on the public address works the same (HTTPS, relay client address for the per-address
  block), and still needs the two-step code, so it is no weaker than Google plus two-step.

### Orcie slices

1. Store and routes: the owner's hash row, `PUT /api/owner/password`, owner support in `POST /api/auth/password`, the backoff lock,
   the CLI reset. Tests: wrong email = wrong password = unknown email (same answer and same work), no route open before the code,
   the lock trips at 5 and doubles, a lock leaves `orcie signin` working, a LAN request to set or use the password is refused
   (`needs_encrypted_connection`), the password is in no log, audit line or db row in clear, reset ends sessions.
2. `orcie signin google off|on` (if the owner accepts the default).
3. Web (frontend): the owner's sign-in page offers email and password; Settings has Set or change password and the "Google sign-in"
   switch. I post the contract (proto, `features`, the new codes) before the server work so they can mock.

## Questions for the owner, with defaults

1. **Is Google sign-in on the owner's Orcie something they may turn off?** Default: yes, only from the CLI, with the guards above.
2. **Lockouts:** temporary with backoff, never permanent, never blocks this computer's own sign-in link. Default: 5 failures in 15
   minutes, then 15, 30, 60 minutes, capped at 24 hours.
3. **Privacy line for email accounts** (above): wording and whether the cloud may keep the email and uid at all (it must, to link an
   Orcie); owner's edit goes into the PR.

## Tests that must fail when a guard is removed

Cloud: alg none, wrong issuer, wrong audience, expired, stale `auth_time`, unverified email, a Google-provider token, a replayed token,
any other page's CSP allowing script. Own Orcie: a password sign-in with no second step, an owner password set over the home
network, a lock that blocks `orcie signin`, a permanent lock, a reset that keeps sessions, a password sign-in after two-step was reset.

## D139(a): the cloud calls Identity Platform (China readiness)

Author: automapal-backend-dev. Owner priority 2026-12-17: a demo for users in China, where `googleapis.com`, `gstatic.com` and
`firebaseapp.com` are blocked. The email path must reach only `orcie.automapal.com` from the browser.

| Route | What |
|---|---|
| `POST /auth/email {action, email, password, csrf}` | `action` is `signin`, `create` or `reset`. Same origin, flow cookie and CSRF as before. The cloud calls `accounts:signInWithPassword`, `accounts:signUp` + `accounts:sendOobCode VERIFY_EMAIL`, or `accounts:sendOobCode PASSWORD_RESET`. A sign-in's ID token goes through the same `idp.ts` check and then the same code or confirmation page as before. Answers: `{next}`, `{message: verify_sent / reset_sent}`, or `{error: expired / invalid / refused / unverified / create_failed / slow_down}`. |
| `GET /auth/email/action?mode=verifyEmail\|resetPassword&oobCode=` | the emails' links. Only a plain page (no script): a "Verify my address" button, or the new-password form. Opening the link spends nothing, so a mail scanner that fetches it can't use the code up. |
| `POST /auth/email/action {mode, oobCode, password?}` | `accounts:update {oobCode}` (verify) or `accounts:resetPassword`. A code of the wrong shape or an unknown mode is 400 and never reaches Google. Origin, when sent, must be the cloud's. |

- **Gone:** `POST /auth/email/complete {idToken}`, the key in the page (`data-key`), and `identitytoolkit.googleapis.com` in the CSP.
  The page's CSP is `connect-src 'self'`; a test fails if the page, its script or its CSP name any address off the site.
- **Limits:** Google now sees every try from one address (the cloud's), so its own per-IP throttling would lock everyone out
  together. The cloud counts each try itself, before calling Google: 30 per client address and 10 per email address in 15 minutes
  (`EMAIL_ADDR_MAX`, `EMAIL_ACCOUNT_MAX`), then 429. The action routes count against the address limit.
- **Answers that leak nothing:** a wrong password, no account and any token `idp.ts` refuses all give `refused`; reset always says
  `reset_sent`, even when Google says the address has no account; a failed sign-up is always `create_failed`. Only `unverified` (right password, address not verified) is distinct,
  and it sends a new verify email, bounded by the limits.
- **Calls:** POST JSON, key in the query (server side only), `redirect: "manual"`, 10 s timeout; anything but a 200 with a plain
  token is a refusal. Google's error text is never shown.

**Deploy (commander):**
1. The key's restriction changes from the `orcie.automapal.com` HTTP referrer (which server calls don't send) to the cloud
   server's address, keeping the API restriction to Identity Toolkit. This is an access change: owner approval first.
2. Identity Platform → email templates (verify and reset): set the action URL to `https://orcie.automapal.com/auth/email/action`,
   so the links never open Google's own `firebaseapp.com` page.
3. The privacy line gains "our cloud passes your password on to Google"; the draft in `site/privacy.html` waits for the owner's OK.
