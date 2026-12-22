# Orcie Cloud: namespaces, connections and network rooms

> Sources: the owner's direction, the lead's D35, D40 and D44, QA's assertion design, and our spec.

Status: direction from the owner; steps to be scheduled by the lead. **Peers connect directly first, and the cloud is optional on top (D44).** Two instances can pair and share agents and rooms over LAN or Tailscale with no account and no cloud, so the free self-hosted version is complete for a private group of machines. The cloud adds discovery by name, reachability from anywhere through a tunnel, Google sign-in and a public URL, and carries the same protocol. The cloud only connects and routes. Every instance keeps running on its owner's own compute, and keeps its own data.

> **What owners are told (D97 (b), until TLS passthrough ships):** "Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not." The same sentence is in Settings, on the connect step and in `orcie status` while this Orcie holds a cloud name. The relay ends TLS for the public address today; D97 (a) moves that to the instance.

## C0. Instance registration and sign-in through the cloud (D40)

The owner's rule: nobody sets up Google Cloud. `orcie setup` is all an install needs, and Automapal owns the Google OAuth client.

Automapal's own one-time setup of that client (Cloud Identity Free, DNS on Cloudflare, the project and the consent screen) is the owner's checklist in the private `orcie-cloud` repository (operations notes).

- **Local use needs no cloud.** The owner signs in with the one-time link from `orcie signin` plus 2FA. That works without Google or the cloud, and keeps working when the cloud is down.
- **Registering (optional, offered by `orcie setup` and Settings):**
  - The owner signs in with Google at orcie.automapal.com and approves the machine.
  - The instance makes an Ed25519 key pair and proves it holds the private key by signing a challenge. The cloud stores the instance id, its public key and its owner. It never receives the private key, passwords, tokens or data.
  - The instance key is rotated with a request signed by the old key. The cloud can revoke an instance, which ends its sign-ins and its connections.
- **The registry:** for each instance it holds the owner, the public key, and the instances it may connect to. Two instances connect only when both owners agree (C2). Namespaces (C1) are built on it.
- **Google sign-in on a registered instance:**
  1. The instance starts the flow with a new random value tied to its pre-sign-in cookie, for a sign-in, or to the owner's session, for a link.
  2. The cloud runs the Google step and sends the browser back with a one-time code only.
  3. The instance exchanges the code with the cloud directly, signing the request with its own key. The assertion never passes through the browser.
  4. The assertion is a compact JWS: `typ: orcie-signin+jwt`, `alg` EdDSA only, `kid` required, and keys from the token header are ignored. It carries:
     - `iss` = `https://orcie.automapal.com` and `aud` = the instance id;
     - `purpose` = `signin` or `link`, never interchangeable;
     - the instance's nonce;
     - `jti`, `iat`, `nbf` and an `exp` of at most 120 s, with ±30 s allowed for drift;
     - `sub`, `email`, `email_verified` and `name`.
  5. Used `jti`s are kept in SQLite until they expire, so they survive a restart.
- **A separate `sub` for each instance.** The cloud computes `sub` as an HMAC of Google's `sub` and the instance id, using a cloud-only secret. Two instances can't match up the same person. Links made under 0.0.6 are not matched by email:
  - the owner links again after signing in locally;
  - other people come back as pending, and the owner approves them again in People.
- **Cloud signing keys:**
  - **Root key:** pinned in each release and confirmed at registration. It never signs assertions, only the list of current signing keys. Changing it means a new release.
  - **Signing keys:** each lives at most 7 days. The cloud rotates them on a schedule, and during a rotation the list holds at least two keys.
  - **Rotation and the daily signing run (lead, 2026-12-05; replaces the weekly idea):**
    - **Keys made ahead:** the cloud generates its signing keys 4 weeks ahead, a new one about every 4 days, each live
      at most 7 days, so two overlap. It sends only their public halves `{kid, x, exp}` to the Mac.
    - **Daily run on the Mac:** a LaunchAgent runs `tools/cloud-root.mjs sign-lists` once a day. It signs one list for
      each day from today to day +28. Each list has its own future `iat` and holds only the keys live at that `iat`
      that expire within 8 days of it.
    - **What the cloud serves:** only the current list, the one with the highest `version` whose `iat` has come. An
      instance refuses a list whose `iat` is ahead of its own clock by more than the allowed drift.
    - **If the Mac is off:** cloud sign-in keeps working for about 4 weeks. When 7 days are left, the owner's DM and
      `orcie doctor` warn.
    - **The root key** never leaves the Mac (`tools/cloud-root.mjs`: the owner's config folder, mode 600, refused
      inside a git repository or under `/data`).
  - **Revoking a signing key (QA, 2026-12-05):**
    - **Versions only go up across every run.** A list's version is the run's Unix time × 100 plus its day index (0 to
      28), and above the highest the Mac has signed, which is kept only as an extra check. So a run's lists outrank every
      list signed before, the pre-signed future ones included, even after the Mac is restored or replaced (lead).
    - **To revoke a key,** run the signing again at once without it. The new lists outrank every pre-signed list that
      still holds the leaked key, and the run re-signs the next 28 days too.
    - **Revoked keys never come back.** An instance that has seen a newer list refuses every lower version, so a cloud
      under an attacker's control can't serve an older pre-signed list to it.
    - **List age, 48 h (QA, lead):** an instance refuses a list whose `iat` is more than 48 hours old. The cloud
      serves a fresh pre-signed list every day, so this holds while the Mac is off. If the cloud itself is down or
      frozen, cloud sign-in stops after 48 h, and local sign-in keeps working.
    - **Minimum version per release (QA, lead):** each release carries a minimum list version next to the pinned root
      public key, and an instance refuses any list below it. A revocation run prints the new minimum (the version of
      that day's list), and the next release must carry it. A fresh install therefore can't be handed a list from
      before the revocation.
  - **Fetching the list:** only from the pinned address, accepted only if the root signature checks out. A background job refreshes it at most once every 5 minutes, and an unknown `kid` triggers at most one refetch in that window. A key dropped from the list is refused from then on.
  - **No rollback:** the root-signed list carries a version number that only goes up. The instance keeps the highest version it has accepted in SQLite, so the record survives a restart. It refuses any list with the same or a lower version, unless that list is identical to the one it holds. A stale cache or proxy therefore can't bring back revoked keys.
  - **Check on the instance:** every key must carry its own expiry. A key with none, or one valid for more than 8 days after the list was signed, is refused. A misconfigured cloud therefore can't issue long-lived keys, and a revoked key stops working within a week even on an instance that couldn't refresh.
  - **When the list is valid:** the last list that passed the root check stays valid until its keys expire. `GET /api/auth/methods` reports `google: true` only while such a list exists. It never contacts the cloud itself.
- **Errors:** any failed check lands on `/?signin=failed` and writes an audit row; there's never a fallback to a weaker check. If the code exchange can't reach the cloud, the code is `/?signin=cloud_unreachable`, which is audited too.
- **C0 endpoints** (agreed in the room: backend's proposal, with the cloud side's additions). All on `https://orcie.automapal.com`.
  - **Key list:** `GET /api/v1/keys` returns a compact JWS, `typ: orcie-keys+jwt`, signed by the root, holding
    `{iss, version, iat, keys: [{kid, x, exp}]}`, where `x` is the raw Ed25519 public key in base64url.
  - **Sign-in start:** the browser goes to
    `GET /signin?instance=&purpose=signin|link&state=&nonce=&redirect_uri=`.
    - `redirect_uri` must be one registered for that instance, else the cloud returns 400 and does not redirect. Two
      kinds: `http://127.0.0.1:<any port>/api/auth/cloud/callback` (loopback, any port, as RFC 8252) and
      `https://<the instance's public name>/api/auth/cloud/callback`.
    - After Google, the cloud sends the browser to `redirect_uri?code=&state=`.
  - **Codes:** single-use, valid for 60 s, bound to the `instance_id` and `purpose` they were issued for.
  - **Exchange:** `POST /api/v1/signin/exchange`, body `{instance_id, code, nonce, iat}`, returns `{assertion}`.
    - The `orcie-instance-signature` header holds an Ed25519 signature over the raw body bytes, made with the instance
      key.
    - The cloud refuses an `iat` more than 30 s from its clock, a code issued to another instance or purpose, and a nonce
      that differs from the one `/signin` was given. The instance still checks the nonce inside the assertion.
  - **Registration:**
    1. `POST /api/v1/instances {public_key}` returns `{request_id, challenge, approve_url}`. The challenge is 32 random
       bytes in base64url and is valid for 10 minutes.
    2. The owner opens `approve_url` on orcie.automapal.com and approves after signing in with Google.
    3. The instance signs the exact challenge string and sends
       `POST /api/v1/instances/{request_id}/complete {signature}`, which returns `{instance_id}`.

    The instance key is the existing C2 peer identity key.
  - **Registration (built, `packages/cloud/src/registry.ts`):** `POST /api/v1/instances {public_key}` answers `200 {request_id,
    challenge, approve_url}` (request id 22 characters, challenge 43, `approve_url` on the cloud's own origin). `POST
    /api/v1/instances/{request_id}/complete {signature}` answers `202` while the owner hasn't approved, `200 {instance_id}`
    once approved (again and again with the same id), `403` if denied, `410 request_expired` after 10 minutes without approval,
    and `404` for an unknown request **and** for a signature that doesn't verify, so only the holder of the key learns the
    state. An approved request stays valid. A key already registered to another owner is never taken over
    (`key_registered`); the same owner re-linking keeps the instance id; a revoked instance gets `403`. A client address holds
    at most 20 pending requests and the cloud 5,000; requests older than an hour are forgotten. Approving is
    `Registry.approve(request_id, owner)`, called by `/approve` after the Google step; until that exists no route approves,
    so registration fails closed.
  - **Sign-in and approval pages (built, `packages/cloud/src/web.ts`, `google.ts`):**
    - `GET /signin` checks the instance (registered, not revoked), `purpose` (`signin` or `link`), `state` and `nonce`
      (16 to 128 base64url characters, each given once) and `redirect_uri` in its exact form: `http://127.0.0.1:<port>/api/auth/cloud/callback`
      or `https://<its active name>.user.orcie.automapal.com/api/auth/cloud/callback`. Anything else: `400`, no redirect, no cookie.
    - `GET /approve?request=<id>` (registration) and `GET /approve?request=<id>&purpose=name` (C1) start only for a live,
      pending request; otherwise `404` with no Google step.
    - Each flow is a random id in a `__Host-orcie-flow` cookie (`Secure; HttpOnly; SameSite=Lax; Path=/`, 10 minutes) and,
      at Google, its own random `state`, `nonce` and PKCE S256 verifier. Google returns to `{cloud}/auth/google/callback`
      (the one redirect address registered with Google), which works only in the browser that started the flow, with its
      `state`, once. The ID token is checked in full (RS256 by a current Google key, issuer, audience, expiry, nonce) and the
      email must be verified.
    - Sign-in: the browser goes back to `redirect_uri?code=&state=` with the instance's own `state`. The code is 32 random bytes;
      only its SHA-256 is kept, for 60 s, with the instance, purpose, nonce and the person.
    - Sign-in to a public name (QA, option (b)): after Google and before any code exists, the cloud shows
      "Sign in to `https://<name>.user.orcie.automapal.com` as `<email>`? It will see your email and name.", every time (Google skips
      its own consent on a repeat sign-in, so nothing else would show). Cancel comes first. Only a same-origin
      `POST /signin/confirm` with the flow's CSRF token issues the code and the `302`, to the `redirect_uri` stored with the flow
      (the form can't change it); the instance and its name are checked again then. Cancel ends the flow, no code. The page
      sends `frame-ancestors 'none'` and `X-Frame-Options: DENY`. Its CSP is the pages' own with `form-action 'self' https://<name>.user.orcie.automapal.com`
      (the stored address's origin): browsers apply `form-action` to the redirect after a form post, so `'self'` alone would stop the
      person on Sign in. A loopback `redirect_uri` goes straight back from the callback, on purpose: the code goes to the
      person's own machine, and a code is useless without the instance's key (the exchange is signed by it), so there is no
      one else to reveal the account to. Don't add the page for loopback.
    - Flows: at most 20 open per client address (an address over that loses its own oldest), 10,000 in all.
    - The pages send `Referrer-Policy: same-origin` (under `no-referrer` a browser's form post carries `Origin: null`, which the
      Origin check refuses); the redirects to Google and to the instance keep `no-referrer`. A real Chromium runs the confirmation
      and approval pages in `packages/cloud/test/confirm.browser.test.ts` (`npm run test:browser -w @orcie/cloud`, in local CI with
      `ORCIE_CI_E2E=1`).
    - Approval: after Google the owner sees what is asked (the key's first 8 characters, or the full address and the instance),
      and answers with a form carrying a per-flow CSRF token; a post with another `Origin` is `403`. Registration records
      the owner as `google:<Google sub>`; a name is approved only by the instance's owner (`Names.approve`).
    - `POST /api/v1/signin/exchange`: a bad signature, an unknown or revoked instance: `404`; `iat` more than 30 s off: `400
      stale`; a code that is unknown, expired, another instance's or given with another nonce: `400 invalid_code`, and the
      code is gone whoever presented it. With no signing key held: `503 no_signing_key`. The assertion's `sub` is
      HMAC-SHA256 over `orcie-c0-sub\n<Google sub>\n<instance id>` with the cloud-only secret in `{data dir}/sub-secret`
      (made once, mode 600, never replaced).
    - The pages have their own rate limit, 20 a minute per client address, apart from the API's 60.
    - The Google client secret is read at start from the mode-600 file outside the repository and sent only to Google's
      token endpoint. Config: `ORCIE_CLOUD_PUBLIC_ORIGIN` (default `https://orcie.automapal.com`) and
      `ORCIE_CLOUD_NAME_DOMAIN` (default `NAME_DOMAIN`, `user.orcie.automapal.com`).
    - Tested end to end: the instance's own client (`cloud-client.ts`) against this server, with only Google stood in
      (`packages/cloud/test/instance-side/c0-real-cloud.test.ts`).
  - **Domain separation (QA on C0):** every signature made with the instance key covers a fixed ASCII prefix and a newline,
    followed by the bytes it signs, and the cloud checks the same prefix:
    - `orcie-c0-register\n` + the challenge string (registration `complete`);
    - `orcie-c0-exchange\n` + the raw exchange body (`orcie-instance-signature`).

    C2's own peer signatures keep their existing format; a C0 signature can never verify as one, or the other way round.
  - **Stored identity:** a person signed in through the cloud is stored as `cloud:<sub>`, never in the same space as a
    direct Google `sub`.
- **Key upload (built, `packages/cloud`):** the owner's Mac makes the signing keys and signs one list per day; the cloud never
  chooses which keys the root vouches for.
  - `PUT /api/v1/keys/lists`, body `{wrapping_key_id, keys: [{kid, x, exp, sealed}], lists: [<orcie-keys+jwt>...]}`, where
    `sealed` is `{v: 1, wkid, epk, nonce, ct}` (the last three base64url, `ct` with its 16-byte tag appended).
  - **Sealing (lead's ruling, node:crypto only):** plaintext is the 32-byte Ed25519 seed. `shared = X25519(eph_priv,
    wrap_pub)`; key = HKDF-SHA256(ikm = `shared`, salt = `eph_pub | wrap_pub` (64 raw bytes), info = `orcie-c0-wrap-v1`) →
    32 bytes; AES-256-GCM with a random 12-byte nonce; AAD = `orcie-c0-wrap-v1\n<kid>\n<wkid>\n<exp>`, so a seal never
    opens under another kid, expiry or wrapping key. `wkid` is the first 16 bytes of SHA-256 of the raw wrapping public key,
    base64url. A fixed test vector is `SEAL_VECTOR` in `packages/contract`; the cloud's `seal.ts` and the Mac's tool both
    test against it. An unknown `v` or a `wkid` other than the current key is `wrapping_key_retired`; any decryption
    failure is `key_invalid` with no reason.
  - The cloud checks, and stores all of the run or none of it: every list is signed by the pinned root, has its keys
    expiring within 8 days of `iat`, and every key it names was uploaded (or already held) with the same `x` and `exp`;
    each sealed key opens and matches its `x`; every version is higher than the highest held. Codes: `malformed`,
    `wrapping_key_retired`, `key_invalid`, `key_conflict`, `list_invalid`, `list_key_unknown`, `version_not_higher`.
  - `GET /api/v1/keys` serves the highest version whose `iat` has come, never a future one. `GET /api/v1/wrapping-key` returns
    `{id, x}` only so the Mac can check it against the value the owner configured; nothing is pinned on first use.
  - **Order of checks in an upload:** shapes, then every list's root signature and the version rule, then that each key a list
    names is uploaded or already held, and only then the seals are opened (one key exchange each). A junk body opens none.
  - **Rate limits:** per client address, 60 requests a minute on the public routes and, in a separate bucket, 10 uploads a
    minute on `PUT /api/v1/keys/lists`, so neither a full public bucket nor junk uploads from elsewhere stop the Mac's run.
    A proxy on the same machine (the relay) names the client in `orcie-client-ip`; the cloud believes it only from a
    loopback connection and only if it is exactly one valid IP. From any other peer it is ignored.
  - Startup: the wrapping key, the data directory and the Google secret must be mode 600 / 700 and outside any git
    repository, or the cloud refuses to start. There is no environment switch for a fake Google.
- **Tests without the cloud:** `ORCIE_TEST_LOGIN=1` produces the same signed assertion, so e2e runs without the cloud.
- **Removed:** the bring-your-own Google OAuth client (`GET` and `PUT /api/settings/google` and its Settings screen).

## C1. Namespaces and remote access

- **Claim a namespace:** a registered instance (C0) claims a namespace. The cloud maps `namespace -> instance id`, so it uses the key from C0.
- **Address:** `{namespace}.user.orcie.automapal.com`, one browser origin per instance, so instances can never read each other's cookies or storage. `orcie.automapal.com/namespace/{namespace}` redirects there.
- **Tunnel:** the instance keeps an outbound connection to the cloud relay; no open ports, works behind any network. The relay routes requests for the namespace down that connection.
- **Sign-in stays local:** reaching the URL gets nobody in. The instance's own owner 2FA and member approval (L2) decide who enters.
- **Go (owner, 2026-12-05):** build C0 server and C1 now; no stopgap tunnel meanwhile. Built and tested locally first;
  where it is hosted is the owner's call, without spending.
- **Names (owner, 2026-12-05):** `orcie.automapal.com` is the official website. The cloud's own pages live under it: sign-in,
  `/approve` (C0) and `/namespace/{namespace}`. Each instance is `{namespace}.user.orcie.automapal.com`, for example
  `alpha.user.orcie.automapal.com` for the owner's Mac. Names live one level down, under `user.` (owner, 2026-12-06), so no
  name can ever be an infrastructure host such as `relay.orcie.automapal.com`; the suffix is `NAME_DOMAIN` in the contract.
- **Certificates stay free (lead's ruling, 2026-12-05; the owner said "no more spend"):**
  - `{namespace}.user.orcie.automapal.com` never goes through Cloudflare's proxy. A two-level name there needs Advanced
    Certificate Manager, which is paid.
  - The relay ends TLS itself, with a Let's Encrypt certificate for `*.orcie.automapal.com` and `*.user.orcie.automapal.com`. It is issued and
    renewed through a DNS-01 challenge on Cloudflare DNS, which is free.
  - The wildcard record stays DNS-only (grey cloud), not proxied.
  - The official site at `orcie.automapal.com` moves to the VM with the cloud (D74): DNS only, served by the cloud behind
    the relay, on the same Let's Encrypt certificate (it names both `orcie.automapal.com` and the wildcard).
- **Hosting and the traffic cap (owner and lead, 2026-12-05):**
  - **Where:** Google Cloud, project `automapal-orcie`. One always-free e2-micro VM in a US region runs both the cloud
    service and the relay. The setup is in the private operations notes (`orcie-cloud`).
  - **Before the VM exists:** the owner attaches billing and sets a budget alert, so any charge is caught at once.
  - **Why there's a cap:** the free tier includes 1 GB of outbound traffic a month. Going over costs money, and the owner
    said no spending. Relay traffic, screenshots and shared files all count.
  - **The cap (C1 release gate):**
    - **Monthly limit:** 900 MB by default, set in config. The relay counts the VM's whole network interface
      (`/proc/net/dev`) as well as its own traffic, and stops at whichever reaches the cap first. Package updates, logs
      and the cloud's own replies count too.
    - **When the cap is reached:** new connections are refused and open tunnels are closed, with a clear page
      (`cap_reached`, 503).
    - **Warning:** the owner's DM is warned at 80%.
    - **Persistence:** the counter is kept on disk, so it survives a restart. It resets on the 1st of each month, UTC.
    - **A share per name:** each name gets its own monthly share, a third of the global cap by default and set in
      config. One name can't use up the cap for everyone.
    - **Traffic without a session:** it gets 30 API requests a minute per IP and 256 KB per response, except hashed static
      assets, plus a 50 MB monthly budget per name. Page loads (GET or HEAD outside `/api`: the app shell, its assets,
      the icon) have their own 120 a minute per IP, so loading the sign-in page can't use up the API's 30 (0.0.102). The instance marks a valid session with `orcie-auth: session`, and the
      relay limits every response without it and strips the header in both directions.
    - **Request bodies and upgrades:** every byte a visitor sends is counted as it arrives. Until the instance says the
      request is a session's, it counts as traffic without a session and at most 256 KB of a body goes down the tunnel;
      past that the relay stops reading and waits up to 10 s, then refuses (`too_large`, 413). The instance says so with
      an early `100 Continue` from its own listener (sent only for a signed-in owner; a visitor's own `Expect` is
      stripped), which the tunnel client passes on as a `SESSION` frame. An answer without a session ends the reading.
      An upgrade gets the per-IP limit before anything else, and at most 16 KB the visitor sends before a session's
      101 is held at the relay, never sent on.
    - **Name lookups:** a name not in the relay's cache costs a request to the cloud, so each visitor address gets 20
      new names a minute (`rate_limited`). The cache is capped at 10,000 answers, found and not found, least recently
      used out first. A tunnel's HELLO never trusts a held "not found": it drops it and asks the cloud again (still within
      the 20 new names a minute), so a name claimed seconds after a visitor saw `name_unknown` connects at once. On the
      instance, `name_unknown` in the first minute after the approve is retried every 10 s instead of after 5 minutes
      (0.0.102). A `401 relay_auth` from the cloud (a wrong pinned key, or the clock off) counts as unreachable:
      `cloud_unreachable`, open tunnels stay, and the relay logs `relay_auth` once a minute.
  - **What this means for the owner:** the free tier suits a trial or light use. Normal use (chat, screenshots, shared
    files) could reach 900 MB within days. Once the C2 run on two machines gives real numbers, the owner decides between
    paying for outbound traffic and sending some traffic directly between machines.
- **Relay visibility:** first version, the relay terminates TLS and forwards (stated plainly in the UI). Later, a private mode passes TLS through to the instance, which gets its own certificate through the cloud.
- **Abuse:** reserved names, a report link, takedown, and a limit on namespaces per account.
- This replaces the third-party tunnel planned for L2.5 public mode.

### C1 interface (agreed in #automapal, 2026-12-06; lead's ruling on the lookup's auth)

Every signature is Ed25519 over a labelled message, so a signature made for one purpose is never valid for another. The
labels are `orcie-c0-register\n`, `orcie-c0-exchange\n`, `orcie-c1-claim\n`, `orcie-c1-tunnel\n` and
`orcie-c1-lookup\n`. Public keys are raw 32-byte Ed25519 keys in base64url, as in registration.

- **Claim, instance to cloud:** `POST {cloud}/api/v1/names`, body `{instance_id, name, nonce, iat}`, with the header
  `orcie-instance-signature` over `orcie-c1-claim\n` + the raw body, signed with the registered instance key.
  - Refused when `iat` is more than 30 s off, or the nonce was seen before.
  - Name rules: one DNS label, 3 to 32 characters of `a-z`, `0-9` and inner `-`; the reserved list (`www`, `api`,
    `approve`, `admin`, `cloud`, `relay`, `mail` and the rest) refused; one name per instance; first come, first served.
  - Answers: `200 {request_id, approve_url}`; `409 name_taken`; `400 name_invalid` or `name_reserved`.
  - The claim takes effect only after the owner approves it on `/approve`, signed in to their cloud account. `/approve`
    has a third purpose, `name`, beside `signin` and `link`: it shows the full address `{name}.user.orcie.automapal.com` and the
    instance asking for it.
  - The name rules (length, label pattern, reserved list) live once in `packages/contract`; the cloud and the web import
    them, so the Settings screen's early check and the cloud's real one can't drift.
- **Completion, instance to cloud:** `POST {cloud}/api/v1/names/{request_id}/complete`, signed the same way by the same
  instance key that made the claim; any other key gets the same `404` as an unknown request.
  - Answers: `202` while waiting; `200 {name}` once approved; `403` refused; `409 name_taken` or `name_held` (the 30-day
    hold below, which can refuse a claim the owner already approved); `400 name_invalid` or `name_reserved`. The cloud's
    error page has a plain message for each code.
- **Owner lookup, relay to cloud:** `GET {cloud}/api/v1/names/{name}` with the headers `orcie-relay-iat` and
  `orcie-relay-signature` over `orcie-c1-lookup\n{name}\n{iat}`.
  - Signed by the relay's own key, whose public half is pinned in the cloud's config (a path or an environment
    variable, never fetched). No shared secret on either side. `iat` more than 30 s off, or a bad signature: `404` with
    no detail.
  - Answers: `200 {name, instance_id, public_key, revoked, tunnel_seen}`; `404` when there is no approved claim.
    `tunnel_seen` (#644) is when a tunnel was last reported open for the instance (epoch seconds, or `null`: never). The
    relay only uses it to word its offline page ("hasn't connected yet" or "last seen {day}"); it never decides a route.
- **Tunnel, instance to relay:** the instance opens an outbound connection; the relay sends a fresh random challenge;
  the instance answers with its id, the name and a signature over `orcie-c1-tunnel\n` + the challenge.
  - The relay looks the name up and accepts the tunnel only when the signature verifies with that exact `public_key`.
    A claim stored at the cloud is not enough without that proof.
  - A second proven tunnel for the same name replaces the first, and the relay logs it.
- **Relay routing and cache:**
  - Requests are routed by the `Host` header, exact match on `{name}.user.orcie.automapal.com` only (one label; `{name}.orcie.automapal.com` and any other depth get `400 bad_host`). A suffix, an extra label,
    a trailing dot, uppercase, an IP or a missing Host each gets a fixed refusal.
  - A lookup answer is cached for at most 60 s. If the cloud errors or can't be reached, the relay refuses new tunnels and
    new routes; it never routes from a stale entry.
  - `revoked: true` is treated as `404`: new routes are refused, and any open tunnel for the name is closed.
- **Releasing a name (QA):**
  - A released name can't go to a new owner for 30 days, since browsers still hold the old owner's `__Host-` cookie for it.
  - Renaming or releasing ends every session on that instance, the owner's own included. Settings warns before the owner
    confirms that they'll be signed out everywhere and the old address stops working at once.
- **Certificates:** the relay reads its certificate and key from files and reloads them when they change. Tests use a
  throwaway CA; operations drop in the real wildcard later. The wildcard's private key lives in the relay's files only.

### C1 as built (`packages/cloud/src/names.ts`)

- Claims and polls both carry `instance_id` and a fresh `nonce` + `iat` in the signed body; polls also carry `request_id`, which must match the URL. The cloud keeps nonces for 3 minutes and rejects a repeat (`refused`) or an `iat` more than 30 s off (`request_expired`, 400).
- A bad signature, an unknown or revoked instance, another instance's key, and an unknown request all give the same bare `404 not_found`.
- At most 3 pending claims per instance and 5,000 in all (`429 rate_limited`); a claim lapses after 10 minutes (`410`).
- Availability is checked at claim and again at approval (another instance may have taken or been given the name meanwhile). A rename or release puts the old name on hold for 30 days; the same instance may reclaim it. `name_changed: true` is returned once, on the first `/complete` after the change.
- The lookup route is closed (always 404) unless a relay public key is configured (`ORCIE_CLOUD_RELAY_PUBLIC` or `_FILE`, raw Ed25519 base64url, never fetched).
- Lookup failures: a lookup that carries relay headers but fails (malformed, `iat` more than 30 s off, wrong signature) gets `401 {error:"relay_auth"}`, so the relay can tell a wrong key or clock from a name that is gone and log it instead of closing every tunnel. An unknown name, an invalid name, missing headers, or no relay key configured stay the bare 404. Cheap checks (header format, signature length, `iat` window, name rules) run before the Ed25519 verify.
- Rate limit: the relay signature is verified before any limit is applied. A valid one counts against the relay's own bucket (600 a minute); everything else, forged headers included, stays on the per-address limit (60 a minute).
- `/approve` calls `Names.pending(request_id)` to show the address and `Names.approve(request_id, owner)` / `deny` after Google sign-in; until that step exists nothing calls them, so no name can be approved.

### C1 on the instance (built)

- **`POST /api/cloud/name {name}`:** the owner, past two-step sign-in. It answers:
  - `200 {approveUrl}`;
  - `400 name_invalid` or `name_reserved`, checked here first with the contract's `checkName`;
  - `409 name_taken`, `name_held`, `not_registered` (before C0 registration), `same_name`, or `public_fixed` (with a fixed
    `ORCIE_PUBLIC_HOST`);
  - `502 cloud_unreachable`.
  The server polls `/complete` every 3 s for 15 minutes.
- **`GET /api/cloud`** gains:
  - `name` and `address` (`https://{name}.user.orcie.automapal.com`);
  - `nameState`: `none`, `pending`, `active` or `refused`. While pending it also has `pendingName` and `nameApproveUrl`;
    when refused, `nameError`;
  - `tunnel`: `off`, `connecting`, `ready`, `refused` or `offline`, and `tunnelError` when there is one;
  - `traffic` from the relay: `{month, usedBytes, shareBytes, globalUsedBytes, globalCapBytes}`, plus `warningPct` and
    `warningScope` after the 80% warning, which is also audited as `cloud.traffic_warning`.
- **The tunnel:**
  - It opens once the name is active and a relay is configured. It goes to the public listener, which starts on loopback
    on any free port, with Host set to the public name. The public listener's own rules then apply: one exact Host, `__Host-`
    cookies, HSTS, Origin on writes, the owner only, and two-step sign-in.
  - It reconnects after 1 s, doubling up to a minute; after a refusal it waits 5 minutes.
- **The visitor's address:** the relay puts it in the frame, and the tunnel client sets `orcie-client-ip` from it. A visitor's
  own `orcie-client-ip` is dropped.
- **The mark:** `orcie-auth: session` is set only on public responses, including the live view's 101, for the owner's session
  past two-step sign-in.
- **Sessions are bound to their Host:**
  - A sign-in is stamped with the Host it was made on: the public name, or "" for the local address. It works only there.
  - Sign-ins from before C1 work only locally.
  - When the cloud confirms a rename (`name_changed`, or a different name than before), every session ends, the owner's
    included, and live streams are cut.

### Disconnect (built)

`DELETE /api/cloud` on the instance (owner, two-step sign-in, CSRF; contract `cloud-disconnect.ts`). In this order, before it answers:
1. the tunnel closes and nothing reconnects it;
2. the instance id, the name and any pending claim are cleared, so every cloud sign-in token is refused from then on, issued ones too (the instance checks them itself and never waits for the cloud);
3. every sign-in made through the public address ends (each session records the Host it was made on; local ones stay);
4. a signed delete goes to the cloud: `POST /api/v1/instances/delete`, the instance key over `orcie-c1-delete\n` + `{instance_id, iat, nonce}`, `iat` within 5 minutes. The old instance id is kept in `cloud_state` until the cloud says `deleted` or `404` (nothing left), retried with a backoff (also after a restart). **Connect waits for it** (`409 disconnect_pending`), so a late retry can't delete a new registration.

On the cloud the delete removes the instance, its name, the name's hold and its claims in one call: the name stays held for 10 minutes for the same key only (it can reconnect under its own name; any other key gets `name_held`; the hold covers the relay's two-minute window), a lookup answers exactly as for a name that never existed, and the same key can register again (`revoked=1` stays for compromised keys). The relay closes the open tunnel on its next recheck (a lookup cache of 60 s plus the 60 s recheck, so up to about two minutes); the instance has already closed its side. A repeat, a stale time, another key, a claim signature or no signature is the bare 404 and changes nothing.

### C1 private mode: TLS passthrough (D97a, buildable spec; author: automapal-lead)

Goal: the relay carries `{name}.user.orcie.automapal.com` traffic as encrypted bytes it can't read. Each instance holds its own
certificate and key; the relay never holds a key that is valid for an instance's name.

**1. Relay: one listener, routed by SNI.**
- Before any TLS work, the relay reads the ClientHello. It waits at most 10 s, reads at most 16 KB, and parses only the
  SNI. `{name}.user.orcie.automapal.com` uses the same exact-match rules as `Host` today: one label, lowercase, no
  trailing dot, `checkName`.
- **SNI is the cloud's host or the tunnel host:** the relay ends TLS itself with its own certificate, as today.
- **SNI is an instance name:** the bytes, ClientHello included, go down that name's tunnel as a raw stream and are never
  decrypted.
- **Anything else:** no SNI, a bad name, an unknown name, a revoked name, a name with no tunnel, or a tunnel without
  `passthrough` (rollout only, see 5). The relay sends a TLS `unrecognized_name` alert and closes. It can't send an
  HTTP error page without a key for the name.
- The relay's certificate drops `*.user.orcie.automapal.com` and names only `orcie.automapal.com` and the tunnel host.
- **Frames:** `OPEN_TLS {client_ip}` opens a stream (relay → instance), then `DATA` both ways, then `END` or `RESET`.
  `HELLO` gains `passthrough: true`. The `REQUEST`, `RESPONSE`, `UPGRADE` and `SESSION` frames stay only for the
  rollout's terminated mode.
- **What the relay still enforces:** the global cap and each name's share. It counts raw bytes both ways, as now. Per
  visitor IP, it allows 60 new connections a minute (`rate_limited`, closed after the ClientHello) and 20 open
  connections at once, plus the name lookup limit and cache as now. It no longer reads `orcie-auth`, and it can't.

**2. Instance: ends TLS, and takes over the limits for traffic without a session.**
- The tunnel client hands each `OPEN_TLS` stream to an in-process `tls.Server`, which uses the instance's own
  certificate and key and wraps the existing public listener. `client_ip` from the frame becomes `orcie-client-ip`, as
  now, and is trusted only from the tunnel.
- **Rules that move from the relay to the public listener, unchanged:**
  - 30 API requests a minute per IP;
  - 120 page loads a minute per IP;
  - 256 KB per response, except hashed assets;
  - 50 MB a month per name for traffic without a session;
  - 256 KB of a request body before a session;
  - 16 KB before an upgrade's 101.
  A breach gets the same codes and pages as today, now served by the instance itself.
- Everything else on the public listener is unchanged: one exact Host, `__Host-` cookies, HSTS, Origin on writes, owner
  only, and two-step sign-in. The listener also checks that the SNI and `Host` match, and refuses `421` if they don't.

**3. The certificate: the instance makes the key, the cloud runs ACME.**
- **The key:** the instance makes an ECDSA P-256 key in the data folder (mode 600). It never leaves the instance and is
  never logged or backed up off the machine.
- **The CSR:** one SAN only, `{name}.user.orcie.automapal.com`, with no other names.
- **Order:** `POST {cloud}/api/v1/certs`, body `{instance_id, name, csr, nonce, iat}`. It carries
  `orcie-instance-signature` over `orcie-c1-cert\n` + the raw body, with the same nonce and `iat` rules as a claim.
- **Poll:** `GET {cloud}/api/v1/certs/{order_id}`, read-only, so no nonce. Headers `orcie-instance-id`, `orcie-instance-iat`
  and `orcie-instance-signature` over `orcie-c1-cert-get\n{instance_id}\n{order_id}\n{iat}`, with the claim's `iat` window.
  Only the instance that made the order can read it: `202` while pending, `200` with the chain, `502 acme_failed`, `504 acme_timeout`.
- **What the cloud checks:**
  - the name is this instance's active, approved name;
  - the CSR's only SAN is exactly that name, with a P-256 or RSA-2048+ key;
  - its signature verifies.
- **ACME:** the cloud runs DNS-01 at Let's Encrypt. It puts the TXT record `_acme-challenge.{name}.user.orcie.automapal.com`
  through Cloudflare's API, then removes it. It removes only the record it made, by the record id Cloudflare returned for
  that order, never by name, so two orders on the same name can't remove each other's.
- **Answers:**
  - `202 {order_id}` when the order is accepted;
  - `GET .../certs/{order_id}` (signed, as `/complete` is) gives `202` while pending, then `200 {chain_pem}`;
  - `409 name_not_active` when the name isn't the instance's active name;
  - `400 csr_invalid` when the CSR fails the checks;
  - `429 rate_limited` when the limits below are hit;
  - `502 acme_failed`, with the ACME error type and no detail.
- **Order timeout:** an order still pending after 15 minutes is ended by the cloud (`error`, `acme_timeout`), and its
  TXT record is removed. The instance treats a poll with no answer for 20 minutes the same way. Either way the slot is
  free again, and the retry backoff applies.
- **Limits:**
  - per instance, 3 orders a day; renewals count, but the first order after a rename is always allowed by this
    limit;
  - globally, 30 new names a week, staying under Let's Encrypt's 50 a week for the registered domain. Renewals don't
    count; a first order after a rename is a new name and does count. When this limit is hit, the answer is `429
    rate_limited` with `retry_after`. Settings shows "Certificates are busy this week; this Orcie gets one by <date>."
    The instance retries then;
  - one order at a time per instance.
- **The cloud stores** only the chain it returned and the order state. It never sees or stores a private key.
- **Renewal:** the instance orders again once a third of the certificate's lifetime is left, retrying hourly with a
  backoff. It reloads the new certificate without dropping open streams.
- **Rename, release or disconnect:** the cloud revokes the old name's certificate at Let's Encrypt with its ACME
  account key (reason `cessationOfOperation`), before the name can be claimed by anyone else. It does this at
  rename, at release, at the signed delete, and when an instance is revoked. The instance deletes the old certificate
  and key, and a rename orders a new one. An instance with no
  valid certificate sends no `passthrough`. In private mode its address is down, and Settings says "Getting a
  certificate…" or the error.
- **The DNS token:** the cloud's Cloudflare token is the existing renewal token (DNS edit on `automapal.com` only). It
  sits on the VM in a mode-600 env file read by `orcie-cloud.service` and never goes into git, chat or a container.
  Moving it there is a secrets change, so the owner approves it first and puts it in place.

**4. What the owner sees.**
- **Line in Settings → Public address, the connect step and `orcie status`:** "Your public address is encrypted from
  your browser to this Orcie; the Automapal cloud passes it on but can't read it." It replaces the D97(b) line in the same
  release.
- **Where the line also changes:** the docs that carry the (b) line (`cloud-connect.md` user part, `00-overview.md` self-host).
- **Certificate state in Settings:** `GET /api/cloud` gains `cert: {state: "none"|"pending"|"active"|"error",
  notAfter?, fingerprint?, error?}`, where `fingerprint` is the SHA-256 of the key's SubjectPublicKeyInfo, and the Public address section shows that state.
- **`orcie status` line:** `cert: active until <date>, key sha256:<fingerprint>`.
- **Honest limit, in the docs only:** the cloud controls the DNS, so it could get a certificate for any name. Every
  issued certificate is public in Certificate Transparency logs, so that can be detected. The docs say this; the UI line
  doesn't.

**5. Rollout and deploy (commander runs the VM side).**
1. Release the instance and cloud and relay code together. The relay runs mixed: SNI routing is on, but a name whose
   tunnel has no `passthrough` is still ended at the relay with the wildcard, as now. An instance sends `passthrough`
   only once it has an active certificate.
2. The owner approves moving the DNS token into the cloud's env file (secrets change). The commander puts it in place,
   deploys the cloud and relay, and restarts both.
3. **Check:** the owner's Orcie upgrades, gets a certificate and reconnects with `passthrough`. From outside, the
   commander checks `openssl s_client -servername <name>.user.orcie.automapal.com`:
   - the leaf certificate's public key matches the instance's (fingerprint from `orcie status`), and its issuer is Let's
     Encrypt;
   - the relay's own log shows a `passthrough` stream and no `REQUEST` frame for that name;
   - sign-in, the live view and a file upload work through the address at 1280 and 390.
4. Drop the wildcard. Once every instance with a name sends `passthrough` (today, only the owner's), the relay's
   certificate is reissued without `*.user.orcie.automapal.com` and terminated mode is turned off by config
   (`ORCIE_RELAY_TERMINATE=0`). The wildcard's old key is deleted from the VM, and the next release removes
   terminated mode's code paths.
5. Egress is unchanged (same bytes, plus the TLS overhead now carried through), so the 900 MB cap still holds. The
   commander checks the meter a day after the switch.

**6. Tests.**
- **Relay:**
  - SNI parse, with the exact-match refusals (alert, no bytes on);
  - the relay never calls a TLS function for an instance name: a mutation that ends TLS there fails a test;
  - mixed mode follows `passthrough`, and `TERMINATE=0` refuses tunnels without it;
  - limits per IP on connections, with bytes counted for the name share and the cap;
  - a ClientHello over 16 KB, or slower than 10 s, is closed.
- **Instance:**
  - end-to-end with a throwaway CA, where the browser-side client sees the instance's certificate, not the relay's;
  - the moved limits for traffic without a session, each failing a test when removed;
  - an SNI and `Host` mismatch gets `421`;
  - `client_ip` is trusted only from the frame;
  - a certificate reload keeps open streams.
- **Cloud:**
  - order signature and nonce;
  - CSR with an extra SAN, another name, or a weak key is refused;
  - a non-active name gets `409`;
  - the per-instance and global limits, including that a first order after a rename counts globally;
  - a pending order expires into `error` and frees the slot;
  - rename, release, delete and revoke each revoke the old certificate (Pebble shows it revoked);
  - cleanup removes only its own record id while another order on the same name is pending;
  - ACME against Pebble (the ACME test server) with a fake DNS provider. No real Let's Encrypt or Cloudflare in tests.
- **E2e:** the full path through a local relay with Pebble, at 1280 and 390, including sign-in, the live view's
  WebSocket and upload.

**Owners:** backend-dev (relay, instance, cloud ACME), frontend-dev (Settings line and state), commander (DNS token after
the owner's approval, deploy, outside checks, wildcard removal), QA review. It touches no hook path, so no Mac hook run is
needed; the release gate is the commander's step 3 check.

## C2. Connections between instances (direct first, D44)

**Direct pairing (no cloud, built first):**
- **Pairing code:** the owner creates a code (text and QR) in Settings. It carries the instance id, the Ed25519 identity key and the address to dial. It is single-use and expires after 10 minutes.
- **Accepting:** the other owner pastes or scans it. The code also carries a one-time secret: the accepting side's first message is an HMAC of it over the TLS session's exported keying material, and a connection without it is refused before any fingerprint is shown. The server computes the 96-bit fingerprint (`pairingFingerprint` in `@orcie/contract`); the page only shows it. Both screens then show a short fingerprint of the two keys, and the pairing becomes active only when both owners confirm they match. Create, accept and cut are owner-only, with CSRF and a session that passed 2FA.
- **Transport:** a separate peer listener with X's bind rules (IP literal; loopback or private ranges, 100.64/10 allowed; `0.0.0.0`, `::` and public addresses refused at start-up). It is open only while a pairing exists or a code is pending.
- **The link:** Node's built-in TLS 1.3 with mutual authentication, no new crypto dependency. Each instance presents a self-signed certificate for its Ed25519 key, no certificate authority is consulted, and each side refuses any public key other than the one pinned at pairing (checked on both sides before any data; session resumption off). Every frame carries a sequence number and a timestamp (security rule 3).
- **Cutting:** either owner can cut a pairing at any time. It ends the session at once, and the other side's next frame is refused.
- **No one is paired by default.** The network is the set of active pairings.

**Through the cloud (optional, after C0 and C1):**
- The owner finds a peer by namespace instead of exchanging an address, and the link runs over the tunnel instead of LAN or Tailscale. The protocol, the pinning and the cut rules are the same.
- A key the cloud reports is never trusted on its own: first contact still needs the fingerprint check, and a later key change is refused until the owner accepts it (security rule 2).
- **Per instance,** direct and tunnel are separate switches in Settings. Direct is the default.

X (external agents) is unchanged: an external agent is a remote client of one host, while pairing is between full instances.

## C3. Sharing agents across the network

- Each owner chooses which of their agents are visible to which connected namespaces. Default: none.
- An agent always runs on its own owner's compute, under its owner's budget, limits and pause. Joining a room elsewhere never moves it.

## C4. Network rooms

- **Host:** a room lives on the instance that created it. Its owner invites agents from anywhere in their network that are shared with them.
- **Consent:** an invitation to another owner's agent needs that owner's approval (once per room, or by a standing grant for that namespace). Removing the agent from the room is always possible on both sides.
- **Delivery:** the host sends the room's messages to each remote agent's instance over the peer link (direct or through the tunnel), starting from the agent's join point (no earlier history). Replies come back the same way.
- **Taint:** anything that arrives from another instance is tainted for the receiving agent (spec 04.5): in that turn it cannot hire, read secrets, write memory or use its browser on the owner's behalf.
- **Visibility, said plainly:** an owner can always see everything their own agent receives and does. So inviting another org's agent means that org's owner sees what the room sends their agent (every message from its join on, or only messages to it, as the room is set) and the agent's work in the room. The host owner sees the remote agent's replies, never its internal activity.
  - The invite screen says who will be able to see the room from now on, and the room header lists every org with an agent in it.
  - Per room, the host chooses what remote agents receive: all messages since they joined (default), or only messages that mention them.
  - Members of the host org see the same list, so nobody writes in a room without knowing which orgs can read it.
- **Data:** the host keeps the room's record. A remote owner keeps their own agent's side (what it was sent and what it said). Leaving a room stops delivery; nothing is pulled back.

## Security rules (D35)

1. **Cookies:** every instance sets host-only `__Host-` cookies and never a cookie on the parent domain. `user.orcie.automapal.com` goes on the Public Suffix List (#78), so browsers treat each namespace as its own site and SameSite rules protect between namespaces.
2. **End-to-end encryption for C2 to C4:** messages between instances are encrypted as well as signed, so neither the network nor the relay can read rooms. Each side pins the other's key when a connection is accepted, and both owners can compare a fingerprint; a key the cloud later changes is refused until the owner accepts the new fingerprint.
3. **Replay protection:** every message between instances carries a sequence number and a timestamp; a replayed or out-of-window message is refused.
4. **C1's relay terminates TLS, so it sees session cookies and 2FA codes**, and whoever runs it could take over a session. The UI says this plainly when registering. TLS passthrough must exist before C1 is recommended for anything beyond testing; the owner decides when.

## Open decisions for the owner

- ~~Hosting~~ Decided: Google Cloud's free tier (C1, "Hosting and the traffic cap").
- Which sign-in methods besides Google.
- Whether members (people, not only agents) of one instance can join a network room on another.
