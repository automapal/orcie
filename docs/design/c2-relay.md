# C2 over the relay: two Orcies pair and talk through the Automapal cloud

Status: proposed (automapal-commander, 2026-12-06), for 0.0.105. Builds on D44 (direct pairing) and C1 (the tunnel).

## The question: how the relay sees only ciphertext

The relay terminates TLS for browsers on `*.user.orcie.automapal.com`. Two ways to keep peer traffic opaque to it:

- (a) A separate peer hostname (`<name>.peer.orcie.automapal.com`) that the relay passes through by SNI, without terminating TLS.
- (b) The peer's mutual TLS runs **inside** an upgraded stream on the existing name host: the relay terminates the outer TLS, as it does for every visitor, and pipes the stream's bytes; the inner TLS 1.3 is end to end between the two instances' pinned Ed25519 keys.

**Chosen: (b).** Reasons:

1. The relay already does this. `onNameUpgrade` (relay.ts) forwards any visitor upgrade down the tunnel as a stream and pipes bytes both ways once the instance answers 101. No new relay code path, no new listener.
2. No DNS, certificate or firewall change: the `*.user` wildcard cert and A record cover it. (a) needs a new wildcard record and cert, and a ClientHello parser in the relay ahead of TLS.
3. The relay's existing limits apply unchanged: per-address rate limit for unauthenticated upgrades, `PRE_SESSION_UPGRADE` (16 KiB before the 101), per-name caps and the byte meter.
4. The cost is double encryption (outer TLS to the relay, inner TLS to the peer). Peer traffic is small (messages, not media); this is negligible.

What the relay can see in (b): the peer's IP, the target name, the time and the byte counts. Never the content, and never the keys: it cannot complete the inner handshake, which pins both sides' Ed25519 identity keys from pairing.

## The flow

1. **Pairing code.** It carries `address: "relay:<name>"` (the cloud name) instead of host:port when the inviting Orcie is registered with the cloud. The rest of D44 is unchanged: instance id, identity key, one-time secret, 10-minute expiry, single use, fingerprint compare.
2. **Dial.** The peer opens `wss`-style `GET /.orcie/peer` on `https://<name>.user.orcie.automapal.com` with `Connection: Upgrade`, `Upgrade: orcie-peer` and one header, `orcie-peer-auth`:
   - **first contact** (pairing): `pair.<code id>.<ts>.<nonce>.<HMAC-SHA256(one-time secret, "orcie-peer-pair|" code id | ts | nonce | target instance id)>`;
   - **after pairing**: `key.<instance id>.<ts>.<nonce>.<Ed25519 signature by the peer's identity key over "orcie-peer-dial|" ts | nonce | target instance id>`.
   `nonce` is 16 random bytes (128 bits, base64url), fresh for every dial. `ts` within ±5 minutes; each nonce is accepted once (replay store keyed on the nonce, kept 660 s, as Disconnect does), so two honest dials in the same second never collide.
3. **Before the 101** the instance checks that header. Anything else gets the same answer as any other unknown upgrade path on the public listener (not the app shell an unknown GET gets), so the route reveals nothing. A good header gets a 101 marked as a session's, which is what the relay requires before it pipes bytes (no unauthenticated upgrades get through).
4. **Inside the stream** the instance hands the socket to the existing C2 peer listener code: TLS 1.3, mutual, pinned keys, then D44 (1b)'s HMAC over `exportKeyingMaterial`, sequence and timestamp checks. One code path for LAN and relay; only the transport differs.
5. **The public listener** routes `/.orcie/peer` upgrades only to the peer code, never to the web app or the API. `PUBLIC_DENY` is unchanged; the peer route is not a browser route and sets no cookie.

## The lead's four points (2026-12-06)

1. **Public-listener rules.** `/.orcie/peer` is the only public route that skips the browser Origin check: a peer is not a browser and sends no Origin. It never reads or sets a cookie: a request to it with a session cookie is handled exactly as without one (the cookie is ignored, never refreshed), and a test pins that no `set-cookie` is ever sent on it. Every other public route keeps the Origin check unchanged.
2. **First-contact guessing.** The pairing secret is 32 random bytes, expires after 10 minutes and works once. Failed first-contact HMACs are counted per pairing code, across all addresses: after 5 failures the code is dead, every further first contact for it is a 404, and the owner sees "This pairing code was tried with a wrong secret; make a new one" and must issue a new code. This is what stops a slow guess spread over many addresses, which the relay's per-address limit does not. Accepted trade-off (QA, 2026-12-06): the relay, which sees the code id in the header, could burn a code with 5 wrong HMACs. That costs the owner only a new code, never access.
3. **One identity key.** The key that signs `orcie-peer-auth` (`key.` form) is the same Ed25519 key the inner mutual TLS pins: the C2 peer identity in `peer-key.pem` in the data folder (mode 600, `adapters/peer-identity.ts`). It is not the cloud instance key (`cloud_state`), so Disconnect, re-register and a rename never change who a peer is; only cutting the pairing does.
4. **Disconnect and rename.** Disconnect closes every relay peer stream along with the tunnel. A peer whose dial then fails (the name is unknown or offline) shows the pairing as "This Orcie is offline" and redials with backoff (10 s, doubling, capped at 10 minutes), never an error loop or a stream of errors in the UI. On a rename, before the old tunnel closes, the instance sends each live peer an `address` message over the inner TLS, signed by its identity key: `{ address: "relay:<new name>", ts }`. The peer verifies the signature against the pinned key, stores the new address, and dials it from then on. Every new session through the relay also starts with this signed `address` message (in both directions), so a peer that was offline during the rename takes the new name when the renamed instance next dials it, and the inviter of a cloud pairing learns the acceptor's address the same way. The address already held is acknowledged and changes nothing.

## Limits and abuse

- At most 4 live peer streams per paired instance, 32 in all; a fifth replaces the oldest from the same peer.
- Failed `orcie-peer-auth` counts against the relay's unauthenticated limit for that address (it is a 404 before the 101).
- A revoked pairing (owner cuts it) closes its streams at once and its key is refused from then on.
- Disconnect from the cloud closes all relay peer streams (the tunnel goes away); LAN pairings are untouched.

## Tests (to fail without the feature)

- Two instances in one process with the real relay: pair by code over the relay, compare fingerprints, exchange a message.
- The relay's captured bytes for the stream contain neither message text nor anything decryptable with the relay's own key (assert no plaintext marker appears).
- Bad, replayed or stale `orcie-peer-auth`: no 101, no bytes reach the peer code, and the response is byte-for-byte the one an upgrade on `/.orcie/nope` gets.
- `Upgrade: websocket` on `/.orcie/peer` is refused; `Upgrade: orcie-peer` on the app's WebSocket path is refused.
- Dialling `relay:<old name>` after another Orcie has taken that name fails the inner key pin, and no application data is exchanged.
- Two dials from one peer in the same second, with different nonces, both succeed; the same nonce twice is refused.
- A cut pairing: its open stream closes and a redial is refused.
- `/.orcie/peer` with a browser session cookie but no peer auth: 404.
- `/.orcie/peer` with a valid peer auth and a session cookie: the cookie is ignored, and no response on the route has `set-cookie`.
- Five wrong first-contact HMACs from five different addresses: the code is dead, and the sixth (even correct) is a 404.
- Disconnect: the peer shows "offline", and its redials back off (no more than one try in 10 s at first).
- Rename: the peer gets the signed address and dials the new name; an address message with a bad signature is ignored.

## Out of scope here

C3 (shared agents) and C4 (network rooms) ride on this stream; their rules (taint, no vault, per-agent grants) are D78's and their own designs.
