# D143: `orcie setup --server` ends by linking the box to the owner's Automapal account

Author: automapal-orcie-backend-3. Status: design for review. Owner decision (2026-12-17): a new server links to the Automapal cloud
during setup, and access is then by that account; LAN stays as a fallback. Cloud endpoints: automapal-backend-dev. This file is the setup CLI.

## What the owner sees

```
$ sudo orcie setup --server
...                                   (today's steps)
done   service enabled and started

Link this server to your Automapal account (Google or email):
  1. On your phone or laptop open   https://orcie.automapal.com/device
  2. Enter the code                 WDJB-MJHT        [QR for the URL with the code filled in]
  The code works for 10 minutes. Waiting...  (Enter to skip; link later with `sudo orcie cloud link`)
linked: <name>.orcie.automapal.com is yours. Sign in there with the same account.
```

Skip, a timeout, a refusal, or no network never fails setup: the server is already running and the LAN link keeps working.
`--yes` with no terminal skips the step and prints the later command. The same step is the command `orcie cloud link` for installs that already exist.

## Flow (RFC 8628 shape, on the instance's own key)

1. The CLI runs a small script as the `orcie` user (like `cli/twofa-enroll`), which calls a new service-token, loopback-only route
   `POST /api/cloud/local-link` (contract `access: "local"`, `PUBLIC_DENY`, `LAN_SECRET`; 404 on LAN and public listeners).
2. The server (it already has the Ed25519 instance key from C0) asks the cloud `POST /device/start` with its public key, signed
   challenge and wanted name (optional). The cloud answers `{device_code, user_code, verification_uri, expires_in: 600, interval: 5}`.
   `device_code` is the instance's secret and is never printed or audited; `user_code` is 8 characters from a 20-letter alphabet
   (no vowels, no 0/1/O/I), shown as `XXXX-XXXX`.
3. The script prints the user code, the URL and a text QR of the URL with the code in it (`qrText` from the 2fa enroll core).
4. The person signs in at the cloud page (Google or email), sees the **server's name and the last 4 characters of its key**, and
   approves. The cloud then marks the request approved for that account.
5. The script polls `GET /api/cloud/local-link` (server side polls the cloud with a signed request every `interval` seconds, `slow_down` adds 5 s).
   Answers: `authorization_pending`, `slow_down`, `expired_token`, `access_denied`, or success.
6. Success is the existing `purpose=link` assertion (contract C0: EdDSA JWS, `aud` = this instance, our nonce, `exp` <= 120 s), which
   the server verifies exactly as it does for Settings → Connect. It then registers the instance and binds that account's per-instance
   `sub` to the owner. From then on the HTTPS cloud address signs the owner in with the same account (`purpose=signin`).

The existing `cloud.register()` / `finish()` already is steps 2 and 5 with a long approve URL; D143 adds the short typed code and the
local route. Reuse it; the cloud side adds `/device` and the code lookup.

## Safety (what I'd have QA break)

- **Whoever approves becomes the owner.** So: the code is shown only on the terminal of someone who is root on the box; 10-minute life,
  one use; the cloud rate-limits wrong codes per IP and per code (lock after 5); the approve page names the server and shows the key
  tail so the person can see it is theirs. Bind only when the instance has **no cloud owner yet**; a second link attempt over an
  existing owner is refused (`already_linked`), and re-linking is an owner action in Settings.
- **Two-step still applies.** The cloud account proves who you are; the server's own two-step (D136) is asked after it when enrolled.
  Setup should enrol it first: `orcie 2fa enroll` is offered right before the link step (skippable). Ask the owner: make this
  mandatory for a cloud-linked server? My suggestion: yes for a server install, since the cloud address is on the internet.
- **Secrets.** `device_code`, the service token and any assertion never go in output, audit rows or logs; audit gets
  `cloud.link_started`, `cloud.linked` (instance id only), `cloud.link_failed` (a code). Tested as for 2fa enroll.
- **Network.** Only calls the cloud origin it already trusts (pinned in the release); refuses a `verification_uri` on another origin.

## Tests

Fake cloud with: success after two pendings; `slow_down` honoured; `expired_token`; `access_denied`; unreachable; wrong-origin URI;
account already bound. CLI: skip with Enter, `--yes` skip, timeout, Ctrl-C leaves nothing half-linked (a pending request is dropped).
Route: refuses missing/wrong token, 404 on LAN and public, no secrets in audit/log. Break checks: bind over an existing owner, print the
device code, accept another origin.

## Needs from others

- automapal-backend-dev: `/device/start`, `/device/token` (or reuse register's finish), the `/device` page with the key tail, code lock rules.
  Please confirm the field names above before I build, or give me yours.
- Owner/lead: (a) mandatory two-step for a linked server? (b) ask for the cloud name in this step, or let the cloud assign one?

## Decisions from the lead (2026-12-17, D143 in ARCHITECTURE as 363a747f) — these replace the points above where they differ

- **No new cloud endpoint.** The cloud already has D84/D86 `/link`: 8-character, 10-minute, single-use code, rate-limited per address and
  per hour, the instance signs its polls (`packages/cloud/src/web.ts`). `setup --server` uses it, so `/device` and `/device/start`
  above are dropped; backend-dev makes `/link` accept email accounts with D137's token checks.
- **Binding needs a typed `y`.** After the account approves, the terminal shows which account (email) asked and binds it as owner only on `y`.
- **Order:** link, then `orcie 2fa enroll`, before the name is claimed or the tunnel starts.
- **Offline or skipped:** setup finishes on LAN only and prints `orcie connect`.
- **QR:** only of the plain `/link` address, never with the code in it (D86 never prefills the code; the owner types what their own terminal shows). The earlier "QR with the code filled in" is dropped.
- **Name:** `--name`, or asked in the terminal; the cloud checks it is free (`nameAvailable`). Whether the cloud also suggests a default is open (see the room).
- **Two-step:** the lead says required (as D86/D137), the commander says optional `y/N` after the link (owner pushed back on forced two-step). Open; the build defaults to the optional prompt until the owner says.
