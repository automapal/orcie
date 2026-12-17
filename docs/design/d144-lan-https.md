# D144: HTTPS on the home network

Author: automapal-backend-dev-2. Status: design for QA review, no code yet. Follows the lead's five rules in the D144 row of
`docs/ARCHITECTURE.md`, and the owner's one-flow target (D143 + D144): `sudo orcie setup` ends by printing ONE link,
`https://<name>.lan.orcie.automapal.com:<lanPort>/<one-time sign-in>`.

## 1. What the owner gets

A cloud-linked server (D143) is reachable on the home network at `https://<name>.lan.orcie.automapal.com:<lanPort>` with a
browser-trusted certificate. Over that address the page is encrypted, so secrets, keys, cloud linking and two-step enrolment work
(over D136's plain http they are refused). Plain http (D136) stays as the fallback wherever the name can't resolve to a private
address (a router or resolver that blocks DNS rebinding) or no certificate could be obtained; `orcie lan status` says which and why.

## 2. The name and the record

- Name: `<name>.lan.orcie.automapal.com`, where `<name>` is the server's own cloud name (already public as
  `<name>.user.orcie.automapal.com`; D143 makes setup claim it). One A record per name, up to 4 addresses.
- The cloud owns the zone's DNS credential. It never leaves the cloud.
- TTL 60 s (an address change shows up within a minute).
- The record exists only while the instance is linked: it is deleted on unlink or when the cloud name is released, and after 30 days
  without a report (a server that is gone must not keep an address in public DNS).

## 3. Address reports

- `POST /api/v1/names/lan-address` (backend-dev's cloud slice; the instance's existing signed-request scheme; the signature covers the body and a timestamp, so a
  report is for that instance's name and nobody else's). Body: `{ addresses: ["192.168.1.20", ...] }`.
- Accepted only for IPv4 in `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`. Refused: public, loopback, link-local (169.254/16),
  multicast, unspecified, and `100.64.0.0/10` (carrier-grade NAT and Tailscale: not a home LAN, and Tailscale has its own name, D107).
  IPv6 is out of scope (no ULA records in v1). At most 4 addresses, sorted and de-duplicated.
- The instance reports at start and on a change (it already watches its interfaces for D136's per-address listeners); never more than
  6 reports an hour per instance, 429 beyond that. The cloud writes DNS only when the set differs from what is stored.
- What the cloud can't check: that the address is really on the reporter's LAN. The signature proves who is reporting, not where.
  See the rebinding risk in section 7.

## 4. The certificate

- The server makes its own ECDSA P-256 key (`<data>/lan-tls/key.pem`, mode 0600, owned by the service user, never leaves the server; the loader refuses any other mode or owner, a symlink, and a certificate that is not for this name, expired or not this key's: `domain/lan-tls-creds.ts`) and a CSR whose only name is
  `<name>.lan.orcie.automapal.com`.
- Reusing D97(a)'s signed, asynchronous certificate orders (`POST /api/v1/certs` with `lan: true`, no second ACME path): `{ csr }`. The cloud checks that the CSR has exactly that one SAN, an allowed key type and
  size, a valid self-signature, and that the instance has an active record. Then ACME DNS-01 (`_acme-challenge.<name>.lan`) with the
  cloud's DNS credential, and it returns only the certificate chain (`<data>/lan-tls/chain.pem`). The cloud never holds the key.
- Orders are asynchronous: the request returns a ticket and the instance polls (signed) every few seconds, up to 90 s during setup,
  then continues in the background. Setup never fails because of it: past 90 s it prints the plain-http link and says HTTPS will
  appear in `orcie lan status` when ready.
- Renewal: certificates last 90 days. The server renews at 30 days before expiry with a fresh CSR (new key each time), retrying with
  backoff (1 h up to 24 h). The listener swaps to the new certificate without a restart (`setSecureContext`).
- Rate limits per instance: 1 order at a time, at most 5 orders a week (the CA's own duplicate-certificate limit is also 5 a week).

## 5. Certificate authority limits (the fleet cap)

All names sit under the registered domain `automapal.com`, which already carries `orcie.automapal.com` certificates, so a CA's
per-registered-domain limit covers the whole fleet. For Let's Encrypt that is about 50 new certificates per registered domain per
week (to be verified against their current documentation before launch; I'm quoting from memory). Renewals of an identical name are
exempt from that limit, so what it caps is **new servers per week: about 50**, not servers in total.

Plan: (1) the cloud keeps a queue and spends no more than 40 orders a week on first certificates (headroom for the other
certificates under the domain); past that, the server is queued: setup says "your HTTPS name is queued; it's ready by <time>; the http link works meanwhile", and the order goes out when the week has room (the cloud alerts the team at 35 first orders in a week, and then we file the CA's free limit-increase request; a second free ACME CA is the fallback; nothing paid); (2) an order is never repeated
for the same name in a week; (3) if demand exceeds 40 a week, the fixes are a CA rate-limit increase request (free) or a separate
registered domain for `lan.*` names (a domain purchase). **Both are the owner's decision; I ask before either.** No paid CA or DNS
plan is assumed.

## 6. How the page changes on https

- A new listener class `lan-tls`: the LAN listener serves TLS on the same `lanPort` when a valid certificate is loaded, plain http
  otherwise (D136 unchanged). The cookie is `Secure` on `lan-tls`.
- **Its own session host and cookie (QA on 625dafc5, must).** `lan-tls` sessions are stored under their own host marker
  (`"\u0001lan-tls"`) with their own cookie name, never `LAN_SESSION_HOST` / `orcie_lan_sid`. A session made on the plain-http LAN
  listener can be read off the wire; it must not be replayable with `Host=<name>.lan...` to reach secret routes. The same split holds
  for one-time links: a link minted for http signs in only on http, a link minted for `lan-tls` only on `lan-tls` (the token records
  its class). Tests in section 8.
- **HSTS** on every `lan-tls` response (`Strict-Transport-Security: max-age=31536000`), so a browser that has seen the https name
  never falls back to http for it.
- Route policy on `lan-tls`: the same as the public address (`publicRouteAllowed`), because it is encrypted: SECRET and owner-power
  routes are allowed for the owner, local-only routes stay 404. Two-step: **not forced** on `lan-tls`
  (owner's answer on D144: the cloud account already signs in). While it isn't enrolled the one-time link alone signs in; once it is
  enrolled (Settings or `orcie 2fa enroll`, at any time) the code is asked as everywhere. One setting, `lan.tls.twoStep` (`skip` default, `required`).
- The one printed link is the existing one-time LAN sign-in (`/api/lan-signin?token=`, 10 minutes, once), minted over the https name.
- The Host check accepts `<name>.lan.orcie.automapal.com:<lanPort>` as well as the bound IPs; Origin must equal it on writes.

## 7. Risks and what leaks (to appear in the docs too)

1. **A private address in public DNS.** Anyone can look up `<name>.lan.orcie.automapal.com` and learn the server's home address
   (such as 192.168.1.20): it reveals the subnet and that the owner runs Orcie, not a way in (it isn't routable).
2. **The name in certificate transparency logs.** Every certificate name is public. The name is already public as
   `<name>.user.orcie.automapal.com`. A shared wildcard certificate would hide names but needs a key every server shares, which the
   key rule forbids.
3. **Rebinding as a service.** Any linked owner can point their name at any private address, and a visitor's browser who opens
   their page would then talk to that address under the attacker's origin. This is how every service of this kind (plex.direct,
   local-ip.sh) works. Mitigations: records are private addresses only; our listener checks Host; routers that check Host or block
   rebinding refuse it; browsers' Private Network Access narrows it. The names are https-only (HSTS, and the plain-http listener
   never accepts the `lan.*` Host), so another machine at the pointed-to address has no certificate for the name and the TLS
   handshake fails: the attacker can reach only a server that holds a valid certificate for that exact name, which is the owner's own.
   What stays is the address leak and the redirect of a visitor to a closed port. It cannot be removed while the address is the owner's word.
   Accepted and recorded in GAPS.
4. **Resolvers that drop private answers** (many routers, Pi-hole, corporate DNS): the name doesn't resolve; plain http stays.
5. **Cloud compromise** could point names at other hosts or order certificates for them (the key stays on each server, so it can't
   read their traffic, but it can send a visitor elsewhere). Same trust as the existing relay (D97).

## 8. Tests (to be written with the code)

Cloud: accepted and refused address classes (each of the refused ones fails a test); signature binds the name; report rate limit;
record deleted on unlink and after 30 days; CSR with a second SAN, a wrong key type, or a bad self-signature refused; the order
queue's weekly cap; the key never in any request body the cloud receives. Instance: key file mode 600 and never sent; renewal timing;
setup prints the queued line after 90 s; a session made on plain-http LAN is refused on `lan-tls` with `Host=<name>.lan...`, and the reverse; a one-time link minted for http fails on `lan-tls` and the reverse; HSTS present on every `lan-tls` response and absent on http; the 35 alert; listener serves the certificate and swaps it without a restart; `lan-tls` route policy table.

## 9. Questions for the owner and lead

- Skip the forced two-step on the LAN https address? (Section 6; one setting; owner answered: not forced, default `skip`.)
- Fleet cap: settled by the commander: 50 a week at Let's Encrypt, queue past 40, alert at 35, free increase request, second free CA.
  I still ask before filing any request or buying a domain.

## 10. Build notes (slice 1, instance side: automapal-backend-dev-2)

- `lan-manager.ts`: with a certificate the same listeners serve TLS on the same port; `reloadTls()` (every minute) swaps a renewed
  certificate in with `setSecureContext`, and reopens the listeners only when plain turns into TLS or back.
- `server.ts`: a TLS request is a LAN request (same Host check, source check and Origin rule, Origin `https://<host>`) tagged
  `lan-tls`: cookie `orcie_lan_tls_sid` (Secure), session host `\u0001lan-tls`, HSTS, the public address's route policy (no
  `lanRefusal`), `via: "public"` in `GET /api/session` so the page treats the encrypted address like the public one. The one-time
  link records its class; a link of the other class gets 401 and is not spent. `?lan=1` mints `https://<name>:<port>/...` when TLS is on.
- Two-step: not forced; `lan.tls.twoStep: "required"` (env `ORCIE_LAN_TLS_TWOSTEP=required`) asks for it as the public address does.
  Env `ORCIE_LAN_TLS_NAME` turns the TLS listener on.
## 11. Build notes (slice 2, the certificate step: automapal-backend-dev-2)

- `adapters/lan-tls-order.ts`: one step per call. Reports the private IPv4 addresses (`POST /api/v1/names/lan-address`, on a change and
  daily), then orders `<name>.lan.orcie.automapal.com` through `/api/v1/certs` with `lan: true` and a CSR of a key made here (fresh each
  time), polls, checks the leaf (exactly that name, one SAN, this key, valid now) and writes `<data>/lan-tls/key.pem` then `chain.pem`
  (0600, atomic). A queued order (the week's cap, `202 queued` with `ready_by`) is polled again on the next step, not re-ordered.
  Renewal starts 30 days before expiry. Failures back off an hour, doubling to six.
- The server steps it at start, when a name becomes active, after a live `lan on`, and every 10 minutes; the listener re-reads the files
  every minute and goes plain to TLS (or back) by reopening on the same port. Unlink or a lost name deletes the key and chain.
- `orcie lan on` is the TLS listener's switch: `main.ts` always gives `lanTls: { dir, twoStep }`, so a live `lan on` has TLS too; the name
  is `<cloud name>.lan.orcie.automapal.com`.
- CLI: `ensureLanTls(deps)` (exported from `cli/ops.ts`) is the one function setup calls after `lan on`: it watches up to 90 s and prints
  ready, queued with the ready-by time, error or not-linked; it never fails setup. `orcie lan status` shows the HTTPS line and `lan link` gives
  the https link without the two-step condition. Both read `POST /api/local-signin/new?lan-tls=1` (service token, local, a read).
