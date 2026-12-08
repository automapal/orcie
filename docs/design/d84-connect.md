# D84: one Google sign-in connects to the cloud and makes you the owner

Status: design for review (automapal-backend-dev), per the lead's ruling: the instance checks Google's own ID token and binds
the owner by Google's `sub`. The cloud passes the token through and never vouches for who owns an instance. The name is
part of the same flow (this replaces the separate Connect-with-name plan).

## D94 changes (owner, 2026-12-07/08; built in the `d94-server` hash)

- **No confirm screens.** Settings checks the name as the owner types (`GET /api/connect/name`, the cloud's public
  `GET /api/v1/name-check`), and **Connect** (`POST /api/cloud/register {name}`, local owner session only) opens Google once.
  The cloud registers the Orcie and the name on Google's return, with no approve page, for a request opened by its own
  one-time link (`?t=`); the typed-code path (`/link`, D86) keeps its page.
- **Stranger protection:** the nonce is made by, kept for and polled only by the local owner session that pressed Connect
  (`GET /api/cloud` from that session runs the poll), used once, 10 minutes. The owner is bound with no confirm step, by
  Google's `sub`, only from a token that passes every check below with that nonce; any failure deletes the registration again.
  Audit `owner.linked` carries the email. Step 3 below and `GET/POST /api/cloud/connect*` are not built.
- **Owner on a new device through the cloud:** `/signin` now gives Google the instance's flow nonce and the exchange returns
  Google's token next to the assertion; the instance recognises the owner only through that token (same checks, this browser's
  nonce). Members keep the pairwise `sub` from the assertion.

## What the owner does

1. Settings → Automapal cloud, on the local address (owner session, two-step passed if set up): types the name
   (`<name>.user.orcie.automapal.com`) and presses **Continue with Google**.
2. One Google sign-in, run by the cloud with Automapal's OAuth client. The cloud page then asks: "Register this Orcie as
   **name**.user.orcie.automapal.com? Its key begins with `abcd1234…`." Cancel comes first.
3. The browser returns to the Orcie's local Settings (loopback callback): "Link **you@gmail.com** as the owner of this Orcie?"
   [Cancel] [Confirm].
4. Confirm: the Orcie is registered under that name and the account is its owner. Nothing else asks for Google again.

## Trust

- The instance holds no OAuth client and no secret (D40). It pins, in the release like the cloud root key, Automapal's Google
  OAuth client id (public, not a secret).
- The owner binding rests on Google's signature only. A broken or compromised cloud can't sign a Google token. It could still
  run its own Google sign-in with someone else's account and the instance's nonce, which it sees; the local confirmation (step
  3) and the 10-minute `iat` limit close that: a stranger's email is declined by the owner.
- The cloud stays the trust root for registration and names (as today), not for ownership.

## Protocol

- `POST {cloud}/api/v1/instances {public_key, name, redirect_uri, nonce, iat, sig}`. `sig` is the instance key over a labelled
  text (`orcie-d84-register\n` + the fields). `redirect_uri` must be `http://127.0.0.1:<port>/api/auth/cloud/callback`.
  `nonce` is the instance's: 32 random bytes, single use, tied to the local owner session. The cloud refuses a taken, held,
  reserved or invalid name (`409`/`400`) before an approve page exists. Answer: `{request_id, challenge, approve_url}`.
- `/approve` runs Google with `nonce` set to the instance's nonce (Google puts it into the ID token unchanged), shows the
  step 2 page (CSRF form, Cancel first, existing headers), and on Approve records the registration and the name, then
  redirects to `redirect_uri?code=&state=<request_id>` (`code`: 32 random bytes, SHA-256 kept 60 s, single use, bound to the
  request). Two pending requests for one name: only the first approved gets it; the second gets `409 name_taken`.
- `POST {cloud}/api/v1/instances/{request_id}/complete {signature, code}` (signature over the challenge, as today) →
  `200 {instance_id, name, id_token}`, where `id_token` is Google's ID token exactly as Google issued it. A wrong code gets the
  same `404` as a bad signature. The cloud keeps the token only until this call.
- Owner sign-in on the public address afterwards (QA): the instance already starts each sign-in with a fresh nonce bound to
  that browser's pre-sign-in cookie (D40). The cloud now passes that same nonce to Google, and the `signin` exchange returns
  Google's `id_token` next to the assertion. The instance runs the same token checks as Connect on it (below: algorithm, key,
  `iss`, `aud`/`azp`, `exp`, `iat` at most 10 minutes old, `email_verified`, and the nonce of this browser's flow, spent once).
  Only a token that passes is matched against the owner's Google `sub`; a replayed owner token, or one carrying another flow's
  nonce, is a stranger. Members keep D40's pairwise `sub` from the assertion.
- Older Macs (no `name`/`redirect_uri`): the old polling flow, unchanged, no token. They get the one-time link offer below.

## On the instance

- `POST /api/cloud/connect {name}`: owner, two-step passed if set up, CSRF; on `PUBLIC_DENY` (local only). Creates a `connect` flow bound to this session (`newFlow`, as the link flow),
  with the nonce, and answers `{approveUrl}`.
- Callback (`/api/auth/cloud/callback?code=&state=` for a `connect` flow): only in the session that started it; calls
  `complete`; stores the registration and name (the cloud has them; D84's "no registration without an owner" is kept by the
  undo below). Then checks the `id_token`:
  - RS256 with a current Google key (fetched from Google's published key set, cached by `kid`, refreshed on an unknown `kid`);
  - `iss` is `https://accounts.google.com` or `accounts.google.com`; `aud` is the pinned client id (and `azp`, if present);
  - `exp` in the future; `iat` at most 10 minutes old; `email_verified === true`;
  - `nonce` equals this flow's nonce, which is then spent.
  On success the flow holds `{sub, email}`; nothing is bound yet. The page shows the step 3 question. On any failure after
  `complete` (`token_invalid`, `token_stale`, `email_unverified`, `owner_linked_elsewhere`) the instance sends the signed delete
  at once, so the registration and the name are released and nothing is bound (QA).
- Token checks, exactly (shared by Connect, the link and public sign-in): the header's `alg` must be `RS256`; anything else,
  `none` and `HS256` included, is refused. Keys come only from Google's fixed JWKS URL
  (`https://www.googleapis.com/oauth2/v3/certs`) over TLS, no redirects followed, cached by `kid`; an unknown `kid` refreshes the
  set at most once a minute, otherwise the token is refused.
- A callback with a valid `code`/`state` arriving in a session that didn't start the flow does nothing (`404`, flow untouched).
- `GET /api/cloud/connect` (owner, two-step passed if set up, local only, on `PUBLIC_DENY`), polled by the page every 5 s
  (D86 replaces the callback with polling): `200 {state:"waiting"}` while the cloud hasn't finished; `200 {state:"confirm",
  email}` only after the token checks passed, until confirm, cancel or the 10-minute timeout; `200 {state:"failed", code}` with a
  code from the outcome list below; `404` on the public address, from another session, or with no flow. The email appears only in
  the `confirm` state and is shown as plain text.
- `POST /api/cloud/connect/confirm` (same session, CSRF): binds the owner (`people.setSub(OWNER_ID, sub, email)`), one audit line
  `owner.google_linked` (no email). `POST /api/cloud/connect/cancel`, or no confirm in 10 minutes: binds nothing and deletes the
  registration at the cloud with the existing signed delete. Confirm and cancel from another session get `404` and leave the
  flow untouched. Unlink writes one audit line `owner.google_unlinked`. The page shows the email only as escaped plain text.
- Already connected with no owner Google bound (connected before D84): the connected page offers "Link your Google account"
  once. It runs the same token check through the `link` purpose (the cloud returns the `id_token` from the `link` exchange too),
  local only, with a nonce, the same confirm, and only while nothing is bound.

## Binding rules (QA's points)

1. Connect, the link and confirm are local only (`PUBLIC_DENY`), owner session with two-step passed if set up.
2. Bound by Google `sub`, never by email, only from a token carrying the nonce this session started, `email_verified: true`,
   `aud` the pinned client id, fresh `iat` and `exp`.
4. Binding happens once: if an owner Google is already bound and a different `sub` arrives, it's refused
   (`owner_linked_elsewhere`) and nothing is stored. Changing it is Unlink first: local only, two-step, and it ends every
   session on the public address. The same `sub` again is a no-op.
5. The one-time offer follows the same rules.
6. Owner two-step still applies on the public address after binding; binding grants nothing there until the owner has set
   up two-step (`2fa_enroll_locally`, unchanged). One audit line per binding.

## Outcome codes (for the page)

On the callback redirect to `/settings?connect=<code>`: `confirm` (show the question), `cancelled` (Cancel at Google or the
cloud page), `email_unverified`, `token_invalid` (signature, issuer, audience, expiry or nonce), `token_stale` (`iat` over 10
minutes), `owner_linked_elsewhere`, `name_taken`, `cloud_unreachable`. From confirm: `204`, or `409 owner_linked_elsewhere`,
`404` (no finished flow for this session). The page reads `googleLinked` on the owner's row in `GET /api/people` and shows an
email as the owner only after confirm succeeded.

## Note: re-registering

Disconnect and Connect again gives a new instance id. The owner's binding is Google's own `sub`, so it survives; the Connect
token must carry the same `sub` (rule 4). Members' pairwise `sub`s change, so they come back as pending requests (D40).

## Tests (before code)

Instance:
- Connect, the link and confirm on the public address get `404` and start nothing.
- A nonce already used, a nonce from another session, an expired token, a token with `iat` older than 10 minutes: refused,
  nothing bound.
- `email_verified: false`: refused.
- A token for another client id (`aud`), or signed by a key not in Google's set: refused.
- A different `sub` after binding: refused, the binding unchanged.
- The owner declines the email: nothing bound, the cloud registration deleted.
- Each failure after `complete` (`token_invalid`, `token_stale`, `email_unverified`, `owner_linked_elsewhere`): the signed delete
  is sent and nothing is bound (one test per code).
- An `alg: none` token, and an `HS256` token signed with Google's public key as the secret: refused. Unknown `kid`s in a burst
  refresh the key set at most once a minute.
- `GET /api/cloud/connect`: `404` on the public address, from another session, before the checks pass, and after confirm, cancel
  or timeout.
- Confirm and cancel from another session: `404`, flow untouched. A valid callback in a session that didn't start the flow:
  nothing happens.
- Public sign-in: a valid owner token replayed, or carrying another flow's nonce, or with `iat` over 10 minutes, is a stranger.
- Unlink writes one audit line.
- Confirm binds exactly the token's `sub`; one audit line without the email.
- After binding, a Google sign-in on the public address with that account is the owner and still needs two-step; another
  account is a stranger.
- An older Mac's polling flow still registers and then offers the link once.

Cloud:
- A register request with a changed name, `redirect_uri` or nonce fails its signature; a non-loopback `redirect_uri` is `400`.
- A taken name is refused before an approve page exists; of two pending requests for one name only the first approved gets it.
- The code works once, only for its request; the `id_token` handed over is Google's, with the instance's nonce.

## Headless (D86)

For an Orcie on a cloud desktop or server reached over SSH, with no browser on the box: `orcie setup --name <name>` (and
`orcie connect --name <name>` on an Orcie that's already set up) does the same Connect from the terminal. The trust is the same
as above: the binding rests on Google's signature over a token that carries the instance's nonce, and the owner confirms the
email before anything is bound. Only how the browser step reaches the owner changes.

**One cloud flow for both.** The cloud's register flow already polls (`complete` answers `202 waiting` until approved). D86
keeps that and drops the loopback redirect: no `redirect_uri`, no `code`. The web Connect uses the same polling (the Settings
page opens `approve_url` in a new tab and polls `GET /api/cloud/connect`), so the cloud has one flow, not two.

### Cloud

- `POST /api/v1/instances {public_key, name, nonce, iat, sig}` (signed as above, `redirect_uri` gone from the signed text) →
  `200 {request_id, challenge, user_code, link_url, approve_url, expires_in: 600, interval: 5}`.
  - `user_code`: 8 letters from `BCDFGHJKMNPQRSTVWXZ` (19 letters: no vowels, so no words, and no look-alikes such as 0/O or
    1/I/L; about 34 bits), shown as `WXYZ-BCDF`, case and dash ignored on entry. Single use, bound to the request, gone after
    600 s or on approve or deny.
  - The secret the instance polls with is never shown: every poll is signed by the key that started the flow, over the
    request's challenge (32 random bytes). `request_id` alone gets nothing.
  - `link_url` is always `https://orcie.automapal.com/link`. No link carries the code filled in: the owner types the code the
    terminal shows, so a link sent by someone else can't carry it.
  - `approve_url` is for the web Connect only (the browser that started the flow opens it; it needs no code). It carries its own
    32 random bytes (256 bits, unguessable, single use, gone with the request), never the `request_id`. The `/approve` page shows
    the same name, 8-character key prefix and warning as the phone page, Cancel first.
  - At most one pending request per public key (a new one replaces it) and 10 starts per client address per hour.
- `GET /link`: a form for the code (CSRF, the existing headers). `POST /link {code}`: at most 5 wrong codes per client address
  per 10 minutes (the 6th is refused even if right). A right code leads to the same Google sign-in (with the instance's nonce)
  and an approve page with the name, the first 8 characters of the instance key (the terminal shows the same 8, to compare),
  and: "Only continue if you just ran `orcie setup` yourself." Cancel comes first.
- **Global lockout (a known, accepted limit).** After 200 wrong codes in an hour across all addresses, `/link` refuses every
  code, right ones included, for the rest of that hour, and says "Too many attempts right now, try again in N minutes". Someone
  can use this to block headless Connect for everyone for up to an hour; it can't bind anything. The owner restarts the
  terminal flow for a fresh code once the hour is over. The web Connect (`approve_url`) isn't affected. Each time the
  lockout starts, the cloud writes one log line (start time, count). GAPS has the fix: a right code for a flow that hasn't
  expired always works.
- `POST /api/v1/instances/{request_id}/complete {signature}` (over the challenge, as today) answers `202 waiting`,
  `429 slow_down` (polled faster than `interval`; the instance adds 5 s), `403 refused`, `409 name_taken`, `410 expired_token`
  (the instance stops), or `200 {instance_id, name, id_token}`. The `id_token` is handed over once; the cloud deletes it then,
  or 10 minutes after approval if nobody asked. A poll signed by another key, or any poll after the hand-over, gets the same
  `404`, so only the instance that started the flow ever gets the token.

### Instance and CLI

- The instance key never leaves the server process. The CLI talks to its own server with the service token, like `orcie
  fleet`: `POST /api/cloud/device/start {name}` → `{userCode, linkUrl, keyPrefix, expiresIn}`; `GET /api/cloud/device` → the
  same shapes as `GET /api/cloud/connect` (`waiting`, `confirm {email}`, `failed {code}`); `POST /api/cloud/device/confirm` and
  `/cancel`. These four are service-token only (never a browser session) and stay on `PUBLIC_DENY`.
- The server polls `complete` itself and runs the same token checks on the `id_token` (pinned client id, RS256, `iat` at most 10
  minutes old, `email_verified`, this flow's nonce spent once). Every failure after `complete` sends the signed delete, as above.
- **Printing.** Every value from the token or the cloud that reaches the terminal (the email, the name and the token's `name`
  claim, `user_code`, `link_url`, any outcome text) has control characters and ANSI escape sequences removed first, so a
  crafted token or answer can't rewrite the terminal line.
- The terminal shows: `Open https://orcie.automapal.com/link on your phone and enter WXYZ-BCDF (valid 10 minutes). This
  Orcie's key begins with abcd1234.`
- **The owner question, interactive:** `Link you@gmail.com as the owner? [y/N]`, default No. Only a typed `y` or `yes` on a
  terminal confirms. Anything else, an empty line, a closed stdin, no terminal (stdin not a TTY), Ctrl-C or 10 minutes without
  an answer binds nothing and deletes the registration. `--yes` skips only the engine and install prompts, never this one.
- No flag confirms the owner (lead's ruling). `--owner <email>` was found safe under QA's conditions (exact match after
  lowercasing on a fully checked token, no prompt with it, a mismatch deletes and exits non-zero) and comes back on those terms
  only if a need appears, such as provisioning without a person. Scripts and tests answer through a pseudo-terminal.
- **Two-step before anything is reachable.** After confirm, if the owner has no two-step yet (`orcie setup`, and `orcie connect`
  on an Orcie without it), two-step is set up in the terminal: the authenticator's QR code as text plus the `otpauth://` link,
  one code to check it, then the recovery codes, printed once. Only then is the name claimed, the tunnel started and autostart
  installed, and the address printed. If enrolment is skipped (`--skip-2fa`) or the run stops, the tunnel stays down and
  autostart isn't installed, across restarts, until the owner runs `orcie 2fa enroll` (or `orcie setup` again) in a terminal.
  There is no public setup-code path for a headless box (lead's ruling).

### The two risks QA named

- **Between linking and two-step.** There is no window: two-step is enrolled in the terminal before the tunnel starts, so the
  public address never serves an owner who has only Google.
- **Phishing the code.** Someone starts a flow on their own box and gets the owner to type that code. The owner's Google token
  then carries the attacker's nonce. At most, the attacker gets the owner's Google `sub` (and email) bound as owner of the
  attacker's own box. The owner's existing Orcie isn't affected: its nonce and key don't match, so that token is a stranger's
  there. The typed code (never in a link), the key prefix on both screens, the warning line and the 10-minute life make it
  harder. The reverse (someone approves the owner's code with their own Google account) ends at the terminal question with the
  stranger's email, which the owner declines.

### Tests

- Cloud: `user_code` alphabet and length; the 6th wrong entry from one address in 10 minutes is refused; after 200 wrong
  entries in an hour a right code is refused with the "try again in N minutes" page and one log line is written; a code entered for a flow started by
  another key never hands a token to this instance; a code works once, not after 600 s, not after deny; `approve_url`'s value is
  32 random bytes, works once, and the `request_id` alone opens nothing; polling faster than `interval` gets `429 slow_down`; a
  poll signed by another key, or after the hand-over, is `404`; expiry gives `expired_token`; the `id_token` is handed over once
  and is gone 10 minutes after approval; one pending request per key.
- Instance: the device routes refuse a browser session and the public address; anything but a typed `y`/`yes`, a closed stdin,
  no TTY, and `--yes` with a valid token bind nothing and delete the registration; `--owner` is refused as an unknown flag; an email and
  a name containing `\x1b[` are printed without the escape sequence; a phished flow's token (another flow's nonce) is a stranger
  at public sign-in; a run interrupted after the link leaves the public address answering nothing; `--skip-2fa` then a restart
  leaves it answering nothing and autostart not installed; `orcie connect` on an Orcie without two-step keeps the address dark
  until terminal enrolment is done; a finished run's first public request already needs two-step.
- e2e (commander): headless setup in a clean Linux container against the test cloud, with the code entered by a script; a
  second `orcie setup` with another Google account is refused with `owner_linked_elsewhere`.
