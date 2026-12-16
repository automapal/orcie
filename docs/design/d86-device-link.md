# D86 step 3: the headless `/link` flow on the instance (build plan)

Author: automapal-backend-dev. Status: design for QA review, round 2 (QA's two points on `bf5cb01c`) (lead's ruling 2026-12-16: option (a), in slices, design first;
D99 masking stays). The protocol, the cloud side and the rules are `d84-connect.md` § Headless (QA-approved `4474ae7c`); the
cloud side is built (`POST /api/v1/instances` with `sig` answers `user_code`, `link_url`, `interval`; `/link` and its flow
cookie). This is what the instance still lacks, and in which order.

## What exists on the instance

- `cloud-client.ts` `connect(name, nonce)`: the signed D84 register and `finish()` (one `complete` poll), used by the web
  Connect (`pollConnect`, server.ts). It ignores `user_code` and `link_url`.
- `pollConnect` runs the token checks (`googleKeys.check`: RS256, pinned client id, `iat`, `email_verified`, the flow's nonce
  spent once), then binds the owner at once (D94: no confirm on the web, the local owner session pressed Connect), stores the
  registration, `accountEmail`, and audits `owner.linked {email}`. Settings shows "Linked to {masked}" (D99).
- Nothing serves `/api/cloud/device/*`, and the CLI has no `connect`.

## The flow

1. `orcie connect --name <n>` (later also `orcie setup --name <n>`) calls its own server with the service token:
   `POST /api/cloud/device/start {name}` → `200 {flowId, userCode, linkUrl, keyPrefix, expiresIn}`. `flowId` is 24 random
   bytes, new for each start (QA on `bf5cb01c`, 1).
   - The server makes a fresh nonce, calls `connect`, and keeps one **device flow** (a second start replaces it and deletes
     the first registration at the cloud; a start while a web Connect is in flight is `409 connect_in_flight`, and the
     reverse too, so one nonce is ever live).
   - `userCode` must match `^[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}$`, `linkUrl` must be the cloud's origin with
     path `/link` (its `?f=` flow token is kept: it only spares the owner the global lockout); anything else is `refused`
     and the registration is deleted. `keyPrefix` is the first 8 characters of the instance public key, as the cloud's page
     shows it.
2. The CLI prints the D84 line (`Open <linkUrl> on your phone and enter WXYZ-BCDF (valid 10 minutes). This Orcie's key
   begins with abcd1234.`) and polls `GET /api/cloud/device` every 5 s.
3. `GET /api/cloud/device` runs one `complete` poll at most every `interval` (5 s, plus 5 s after a `slow_down`), and
   answers `{flowId, state: "waiting"}`, `{flowId, state: "confirm", email, name}` or `{flowId, state: "failed", code}`, or
   `{state: "none"}`.
   - On `registered`, the same token checks as `pollConnect` run, with this flow's nonce. A failure deletes the registration
     (signed delete, retried later as today) and fails the flow. A pass binds **nothing**: the flow holds `{sub, email,
     instanceId}` and answers `confirm`.
   - The owner checks done before binding (`owner_linked_elsewhere`, a member's or a blocked person's account) run here too,
     so the terminal never asks about an account that can't be bound.
4. The CLI asks `Link you@gmail.com as the owner? [y/N]` (only a typed `y`/`yes` on a TTY; no flag). Yes:
   `POST /api/cloud/device/confirm {flowId}`; anything else: `POST /api/cloud/device/cancel {flowId}`.
   - **Both name their flow** (QA 1): the `flowId` the CLI got from its own start, and checked again against the one the y/N
     showed. A `flowId` that isn't the live flow's, or a live flow not in `confirm`, is `409 flow_stale` and changes nothing:
     another local process that starts a flow between the question and the `y` replaces the flow (deleting the first
     registration), and the `y` for the old one binds nothing. The CLI then says so and exits non-zero.
   - **confirm** re-runs the owner checks, then `bindOwnerTo(sub, email, "device link")`, stores the registration,
     `accountEmail` and `linkedVia = "link"`, and audits `owner.linked` with detail `{email} via /link` and
     `cloud.registered`.
   - **Nothing reachable before two-step** (QA 2: slice 1 merges, and so auto-releases, before slice 3). Unlike the web
     `pollConnect` (which claims at once), a device confirm claims the name only if the owner already has two-step. Without
     it, no claim is sent, so the relay has no name to route and no tunnel starts; `nameState` is `two_step_required` and the
     CLI prints that the address stays dark until `orcie 2fa enroll` (slice 3 makes the claim follow enrolment). With
     two-step, the claim is the web Connect's (`c1ClaimName`).
   - **cancel**, and a flow left in `confirm` for 10 minutes, delete the registration and bind nothing (audit
     `cloud.connect_failed {cancelled | expired}`).
5. Settings: `GET /api/session` `cloud` gains `linkedVia?: "link"`; the section shows "Linked to {masked} via /link"
   (D99 masking unchanged). The full email appears only in the terminal question and the `owner.linked` audit row (lead).

All four routes are `access: "local"` (service token on loopback, like `/api/fleet`), so a browser session is refused, and
`/api/cloud/device` joins `PUBLIC_DENY`. Every value from the token or the cloud that the CLI prints is stripped of control
characters and ANSI escapes first (the CLI does it, and the server's answers already carry only checked shapes).

## Slices (each: QA review; server and CLI only, nothing on the hook list)

1. **Server:** `connect` returns `userCode`, `linkUrl`, `interval`; the device flow and its four routes; confirm/cancel,
   the audit and `linkedVia`; Settings' "via /link" (a one-line web change, with its test).
2. **CLI:** `orcie connect --name`: the printed line, the poll, the TTY-only y/N, cancel on anything else, the stripping.
3. **Two-step before anything is reachable:** terminal enrolment after confirm, the deferred name claim, the tunnel and
   autostart dark until enrolled (`--skip-2fa` and an interrupted run stay dark across restarts), then `orcie setup --name`.

## Tests

- Slice 1 (server, the test cloud's D84 register): start answers the four fields, and a malformed `user_code` or a foreign
  `link_url` is `refused` with the registration deleted; a browser session and the public address get no device route
  (mutation: `owner` instead of `local`); polling sooner than `interval` makes no `complete` call; a token that fails any
  check, or carries another flow's nonce, fails the flow and deletes the registration; a passing token answers `confirm
  {email}` and nothing is bound until `confirm` (mutation: bind on `registered`); confirm binds, audits `owner.linked`
  "{email} via /link", and Settings' session shows `linkedVia: "link"`; cancel, and 10 minutes in `confirm`, delete and bind
  nothing; device start during a web Connect and the reverse are `409`; a second start deletes the first registration.
  QA 1: start A, reach `confirm`, start B, then confirm A is `409 flow_stale`, nothing is bound and A's registration is
  deleted (mutation: confirm without the `flowId` check). QA 2: confirm with an owner without two-step sends no name claim
  to the test cloud, `nameState` is `two_step_required` and the relay has no route (mutation: claim as `pollConnect` does);
  with two-step the claim is made.
- Slice 2 (CLI, through a pseudo-terminal): only `y`/`yes` confirms; an empty line, `n`, a closed stdin, no TTY, Ctrl-C and
  `--yes` cancel; `--owner` is an unknown flag; an email and a name with `\x1b[` print without it.
- Slice 3: the `d84-connect.md` § Headless instance tests for two-step and the dark tunnel.

## Follow-up (lead: its own GAPS row, after this)

(c) The cloud tells the owner's own Orcie when their Google account is linked to another Orcie (the phishing case), with
that Orcie's name and key prefix. Cloud work, not part of step 3.
