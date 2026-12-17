# D143 (cloud side): a server links to the cloud during setup, by a device code, with Google or an email account

Author: automapal-backend-dev. Status: the cloud slice is built (branch d143-cloud). The lead accepted `/device` on 2026-12-17 if it shares the counters, which it does. Owner decision 2026-12-17: `sudo orcie setup --server` ends with a
device-code step, and afterwards the server's HTTPS cloud address signs the owner in with the same account. No `orcie lan
link` and no SSH tunnel are needed; LAN stays as a fallback. The setup CLI is automapal-orcie-backend-3's; this note is the cloud
and the contract between the two.

## What exists already (D84, D86, D94, D137, D139a)

The cloud already has the RFC 8628 shape, built for headless `orcie setup --name` (D86):

| RFC 8628 | Orcie today |
|---|---|
| device authorization request | `POST /api/v1/instances {public_key, name, nonce, iat, sig}`, signed by the instance key |
| `user_code`, `verification_uri`, `expires_in`, `interval` | `user_code` (8 letters, no vowels, `WXYZ-BCDF`), `link_url`, `expires_in: 600`, `interval: 5` |
| token request with `device_code` | `POST /api/v1/instances/{id}/complete {signature}`: the poll is **signed by the instance key over the challenge**, stronger than a bearer `device_code` (a leaked request id gets nothing) |
| `authorization_pending`, `slow_down`, `expired_token`, `access_denied` | `202 waiting`, `429 slow_down`, `410 expired_token`, `403 refused` (and `409 name_taken`) |
| `verification_uri_complete` | **deliberately absent**: no link carries the code, so a link someone else sends can't carry it (D86) |

Limits are in place: 5 wrong codes per address per 10 minutes, 200 wrong codes an hour across everyone, 10 starts per address an
hour, one pending request per key, codes single use and 10 minutes. The name is claimed in the same signed request (D84), and
the owner is bound by the token checks on the instance plus the terminal question "Link you@x as the owner? [y/N]" (D86).

So D143 needs no new protocol. It needs four changes.

## Changes

1. **`/device`.** The code page also answers at `https://orcie.automapal.com/device`, and `link_url` returns that address.
   `/link` stays the same page, because releases up to 0.1.115 print it. Same CSRF, limits, headers and zh-CN (D140).
2. **Email accounts on the code path.** Today a right code goes straight to Google. With email sign-in on, it shows the same
   chooser as `/signin` (Continue with Google / Sign in with email). The email branch reuses D139(a)'s pages and limits: the
   cloud calls Identity Platform, so it works where Google is blocked. Then the approve page (name, key prefix, the "only
   continue if you just ran `orcie setup` yourself" line, Cancel first). An unverified address gets "check your email" and
   can't approve (D137). One new page, `GET /approve/continue`, shows that approve page after the email step. The
   email page's script navigates there; Google's callback renders the page directly. It is only reachable with this flow's
   cookie and an email sign-in on it.
3. **What the instance gets for an email owner.** `complete` answers `200 {instance_id, name, id_token}`, where `id_token` is the
   Identity Platform token exactly as Google issued it. The cloud hands it over once and deletes it afterwards, or after 10
   minutes, as it does today for Google's.
4. **Sign-in later at the HTTPS address.** The email `/signin` flow already issues the assertion. The `signin` exchange now also
   returns the Identity Platform token next to it, as it does for Google (D94), so the instance recognises its owner the same
   way.

## Trust: the one real decision (lead / owner)

D84's rule is that the owner binding rests on Google's signature, never the cloud's word. For a Google owner nothing changes.
For an email owner there are two honest options:

- **(A, recommended)** The instance checks the Identity Platform token itself: RS256 by Google's securetoken keys, `iss`
  `https://securetoken.google.com/<project>` and `aud` the pinned project id (public), `iat` at most 10 minutes old,
  `email_verified`, `firebase.sign_in_provider == "password"`. It binds `idp:<uid>`, never by email (D137: a Google owner and an
  email owner with the same address are two different people). A password token carries **no nonce**, so what ties it to this
  flow is the signed poll (only the key that started the flow gets it), the 10-minute `iat`, and the terminal question with
  the email.
- **(B)** The cloud vouches with its own signed assertion.

The honest limit of both: since D139(a), the cloud sees email passwords as it passes them to Identity Platform. A
compromised cloud could therefore mint a real token for an email owner, under either option. (A) still means stolen
cloud data alone (a database or a backup, without live passwords) can't produce an owner token. It also keeps one checking
path on the instance for both kinds of owner. Google owners keep the full D84 guarantee. The design doc and the privacy line
should say so.

**Instance side (not cloud; needs an owner from the lead):** `people.bindOwner` and the owner match take a typed subject
(`google:<sub>` or `idp:<uid>`), the Identity Platform checker joins `google-idp.ts`, and two-step is enrolled before the
public address serves anything, unchanged from D86.

## Phishing and the code, unchanged

A code typed by the owner for someone else's flow binds the owner's account to the attacker's own box, never the reverse. The
owner's existing server is unaffected (its key and flow differ). Typed codes only, the key prefix on both screens, the warning
line and the 10-minute life stay. Someone who approves the owner's code with their own account ends at the terminal question
showing a stranger's email.

## Tests (cloud)

- `/device` and `/link` are one page: same limits, CSRF and lockout, and `link_url` is `/device`.
- With email on, a right code leads to the chooser. The email branch ends on the approve page. An unverified address can't
  approve. Cancel denies.
- `complete` hands the Identity Platform token over once, only to the poll signed by the starting key, and it's gone after 10 minutes.
- The registered owner is `idp:<uid>`, and an `idp:` owner never matches a `google:` one with the same email.
- The signin exchange for an email account returns the Identity Platform token. For Google it still returns Google's.
- en and zh-CN on every new page; values escaped through `pageParts` (D140).

## Order

The cloud slice goes after D139(a) (the email proxy, waiting for the owner's privacy sentence) and D140 cloud (a52079bf),
since it builds on both: a first hash about 90 minutes after this design is accepted. The CLI step (`setup --server`) needs only
the existing D86 instance routes and can start now. It works with Google owners until the email slice and the instance-side
binding land.
