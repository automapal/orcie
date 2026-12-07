# D84: one Google sign-in connects to the cloud and makes you the owner

Status: design for review (automapal-backend-dev). Replaces the separate Connect-with-name plan: the name is part of the same flow.

## What the owner does

1. Settings → Connect to Automapal cloud (local address only; owner session with two-step passed, as today).
2. Types the name they want (`<name>.user.orcie.automapal.com`) and presses Continue.
3. The browser goes to the cloud, which runs Google once and shows: "Register this Orcie as **name**.user.orcie.automapal.com and
   make **you@gmail.com** its owner? Its key begins with `abcd1234…`." Cancel comes first.
4. Back on the Orcie: "Connected as **name**, owner **you@gmail.com**. [Confirm]". One click.

That is the only Google sign-in. Afterwards the public address recognises that account as the owner (owner two-step still
applies, D83). Settings → Link Google disappears as a separate step: Settings shows the linked account and Unlink only.

## Answer to the key question

Yes: the cloud's Google step at registration hands the instance a signed statement, with no second OAuth round. The approve
page already signs the owner in with Google (`Registry.approve(request_id, google:<sub>)`). The registration's `complete`
call, which only the key holder can make, now also returns an assertion in the existing C0 format (EdDSA, root-verified key
list, `jti` replay store), with a new purpose `owner` so a `signin` or `link` assertion can never stand in for it:

`{iss, aud: <instance id>, purpose: "owner", sub: <pairwise sub for this instance id>, email, nonce, iat, exp ≤ 120 s, jti}`

The instance's own link flow is not run first: it needs a registered instance to exist (the pairwise `sub` is derived from the
instance id), so it could only come after registration, as a second Google round.

## Protocol changes

- `POST /api/v1/instances` (Connect-with-name folded in) takes `{public_key, name, redirect_uri, state, nonce, iat, sig}`. `sig` is
  the instance key over a labelled text (`orcie-d84-register\n` + the fields), so the name, the return address and the nonce
  can't be swapped in transit. `redirect_uri` must be `http://127.0.0.1:<port>/api/auth/cloud/callback` (loopback only: before
  registration there is no public name). The cloud checks the name first and refuses a taken, held, reserved or invalid name
  with `409`/`400` before any approve page exists. Two pending requests for one name: only the first approved gets it; the
  second approval answers `409 name_taken` and approves nothing.
- `/approve` runs Google, shows the page in step 3 (CSRF form, Cancel first, the existing headers), and on Approve records the
  owner, makes the name active and redirects to `redirect_uri?code=&state=` (`code`: 32 random bytes, SHA-256 kept 60 s, bound
  to the request and the nonce).
- `POST /api/v1/instances/{request_id}/complete {signature, code, nonce}` → `200 {instance_id, name, assertion}`. The code is
  single use and bound to this request; a wrong code or nonce gets the same `404` as a bad signature.
- Older Macs (no `name`/`redirect_uri` in the request): the old polling flow, unchanged, with no assertion. They are offered the
  one-time link below.

## On the instance

- `POST /api/cloud/connect {name}`: owner, two-step passed, CSRF, local address only (`PUBLIC_DENY`). Creates a flow of kind
  `connect` bound to this session (`newFlow`, as the link flow), with its `state` and `nonce`, and answers `{approveUrl}`.
- Callback (`/api/auth/cloud/callback` with a `connect` flow): only in the session that started it. Calls `complete` with the
  challenge signature, the code and the flow's nonce; fetches and root-verifies the key list; verifies the assertion
  (`purpose: "owner"`, `aud` = the instance id returned by this same call, the flow's nonce, expiry, `jti` once). On success the
  flow holds `{instanceId, name, sub, email}`; nothing is stored yet.
- `POST /api/cloud/connect/complete` (same session, CSRF, the page's Confirm): in one transaction stores the registration and
  the active name and sets the owner's `sub` and email (`people.setSub(OWNER_ID, …)`), with audit `cloud.connected` (no email).
  Refused, and nothing stored, if that `sub` already belongs to another person (as the link route does today).
- No Confirm within 10 minutes, or "That's not me": the instance deletes the registration at the cloud with the existing
  signed delete, so there is never a cloud registration without a linked owner.
- Already connected with no owner Google linked (Orcies connected before D84): the connected page shows "Link your Google
  account so you're recognised on your address" once, which runs today's link flow (one Google round). Dismissed, it stays in
  Settings.

## Why the binding is exactly the Google account that did Connect

- The `sub` comes only from an `owner` assertion, which only the cloud's signing key can make, for the account that approved
  that request id on the cloud's page.
- Only the holder of the instance key can fetch it (`complete` is signed), and `aud` must equal the instance id from the same call.
- The flow is bound to the owner's local session (two-step passed), and the `nonce` in the assertion must be that flow's.
- A forged callback (someone who saw the approve URL approves with their own Google and sends the owner's browser the
  callback) still needs the owner's Confirm, which shows the email. The email shown is the assertion's, not a query parameter.

## Note: re-registering changes every `sub`

D40's pairwise `sub` is derived from the instance id. Disconnect and Connect again gives a new id, so every person's `sub`
changes. With D84 the owner is relinked by the new Connect itself. Members come back as pending requests (D40 already says
so); invites and People show "previously approved as …" as today.

## Tests (before code)

Cloud: a register request with a changed name, `redirect_uri` or nonce fails the signature; a non-loopback `redirect_uri` is
`400`; a taken name is refused before an approve page exists; two pending requests for one name, only the first approved gets
it; the code works once, only for its request and nonce; the assertion's `purpose`, `aud`, `nonce` and `sub` are right, and a
`signin` assertion is refused where an `owner` one is expected (and the other way round).

Instance: connect is refused without two-step, without CSRF and on the public address; the callback in another session does
nothing; a wrong `aud`, `nonce`, `purpose`, an expired or replayed assertion links nobody and stores no registration; Confirm
stores registration, name and owner `sub` together; no Confirm in 10 minutes deletes the cloud registration; a `sub` that
belongs to a member is refused; after Confirm a Google sign-in on the public address with that account is the owner and
still needs two-step; an older Mac's polling flow still registers and then offers the link once.
