# D136: home-network (LAN) access (design)

Author: automapal-backend-dev-2. Status: design for QA review before code. Owner direction via the commander; the owner can change any default below.

## What it is
`http://<lan-ip>:<port>` for people on the same home network, off by default. It is a **separate listener at remote level** (like the L2.5 public listener and D107's Tailscale listener): the same request handler tagged with a listener kind, so `isPub`-style checks (remote route list only, no local trust, no host-agent/hook/tunnel routes, owner two-step) apply unchanged. It is not encrypted; everything below is about making that acceptable and visible.

## Commands and setup
`orcie lan on [--port N] [--host <name>]`, `off`, `status`. `orcie setup` asks once: "Who should reach Orcie? This machine only / my home network / anywhere" (the third is the existing public/cloud path). `on` saves `{lan: {on, port, hosts}}` in config and tells a running server (or starts the listener on next start). CLI only; the web never turns it on or off. Settings → Remote access shows the address and the banner state, read-only. Default port: 7787, else the next free of 20; saved, so the address is stable.

## Where it listens
Only on concrete private addresses of this machine, never `0.0.0.0` or `::`: the server reads `os.networkInterfaces()`, keeps IPv4 in 10/8, 172.16/12, 192.168/16, 169.254/16 and IPv6 ULA fc00::/7, and binds each one. A public address is never bound (checked again at bind time; a test lists a public address and sees no listener). Link-local IPv6 (`fe80::`) is out of v1: a browser can't use it without a zone id, so a `Host` for it can't be matched; say so in `status`. Never bound, and never a source (QA on `0b1838b7`): this machine's own bridge and virtual interfaces (docker0, br-*, bridge*, veth*, utun*, lo, tailscale*, vmnet*, the Colima/Lima/WSL adapters), and every network Orcie's agents live in: Docker's default 172.17.0.0/16 and any user-defined bridge Orcie created (read from the engine at start and on the 30 s re-read), Colima's 192.168.5.0/24 and 192.168.106.0/24, and each agent's VM network (D121). The deny list wins over the private-range allow list, even when the machine's real LAN is 192.168.5.x (then `status` says LAN access is unavailable on that network and names the conflict instead of guessing). `::ffff:a.b.c.d` is unwrapped to IPv4 before every check. `status` lists what is bound and what was skipped and why. DHCP changes: every 30 s the set is re-read and listeners are added or closed, so a new address needs no restart and a vanished one stops listening.

## Who may connect (three checks, in order)
1. **Source address**: the socket's remote address (IPv4-mapped IPv6 unwrapped first) must be in a private range, outside the deny list above, **and on-link** for the address it connected to: `(src & mask) == (local & mask)` with that interface's mask. Anything else (a public address, a router's port forward, a Docker or VM container reaching the host's LAN address from its bridge, another subnet) is destroyed at connect, no response, counted. The on-link rule keeps routed agent containers out; the own-address rule keeps NATed VMs out. Neither is enough alone, so the deny list is the third. The cost: a browser on the same machine must use `localhost`, which is the local listener anyway.
2. **Host header**: exactly one `Host`, equal to a bound LAN IP (+ port) or the configured name (`--host`, default the machine's `.local` name), else 421. This is the DNS-rebinding guard.
3. **Routes and sign-in**: the remote route list; owner two-step required (`2fa_setup_required`/`2fa_required`); writes need `Origin` equal to `http://<an allowed Host>`.
The client address for rate limits is the socket address only. There is no proxy, so any `X-Forwarded-For` is ignored (a test: a forged one changes nothing).

## Cookies and sign-in over plain HTTP
A `Secure` cookie can't be set over http, so this listener has its own session cookie `orcie_lan_sid` (no `__Host-` prefix): `HttpOnly`, `SameSite=Strict`, host-only, `Path=/`, not `Secure`, a short life: 2 h hard, 20 min idle, no sliding past the hard end (QA: a sniffed cookie is a full owner session), and never accepted on another listener (and theirs never here). Sign-in is a one-time link from `orcie signin --lan` (10 minutes, single use, valid only on this listener) then the two-step code. Google is hidden (the cloud's `redirectOk` knows only the cloud name). **Owners only** (lead's rule `0b1838b7`): a member, peer or guest session is refused on this listener (named code `lan_owner_only`); no `lan members` switch exists. Google is hidden.

## What the user sees
On every page of this listener a fixed banner: "Not encrypted: anyone on this network can read what you see and type here." It is not dismissable. The web reads the listener kind from `GET /api/session` (`via: "lan"`).

**Any request that sends or shows a secret is refused here** with `needs_encrypted_connection` and a line saying to use the machine itself or an encrypted address (QA: secrets leak in both directions). One table in code (`lan-secret-routes`) classifies every route as `secret` or not, and a test fails if a route is added without a classification:
- shown: vault value reveal, two-step setup secret and recovery codes, API key creation (the key is shown once), export download, any provider token display;
- sent: the export and import passphrase, new vault values, API key use for provider sign-in pastes (provider tokens), password changes, sign-in passwords;
- the two-step code at sign-in is the one exception, because it is the sign-in itself (a code is single use and 30 s), and the one-time link is too (single use, 10 min).
**Owner-power actions are refused over LAN** (QA point 3): sudo, relaxed mode, approvals of tainted actions, grants, hiring, retiring, deleting, import apply, and changing settings of remote access itself. A sniffed cookie can read and chat, not escalate; the user does these on the machine itself or an encrypted address. Chat, reading, pausing and resuming agents, and the browser live view work as on the public listener.

## Audit and limits
Audited: `lan.on`, `lan.off`, `lan.signin_link` (who, the address, never the link), and 421/dropped counts surfaced in `orcie lan status` (not one audit row each). Rate limits as the public listener, per socket address. HTTPS (self-signed or mkcert, which also allows `Secure` cookies and drops the banner) is a later slice.

## Slices
1. `lan-listener.ts`: interface selection (ranges, skip list), on-link and source check, Host check, the re-read loop. Pure and unit-tested with fake `networkInterfaces` and fake sockets.
2. Server: the listener kind in the handler, cookie, banner flag in the session, refused routes (vault reveal, export download), config, CLI `on|off|status` and `signin --lan`.
3. `orcie setup` question and Settings read-only line (frontend).
Hook list: none by name, but the listener touches `server.ts` auth; the commander walks it on a real network (a phone on Wi-Fi, a container, a port forward).

## Tests
Source: a source equal to this machine's own LAN IP or 127.0.0.1 (what a NATed VM looks like; **tested from a Colima VM on the Mac and a Docker Desktop container**), a public source, a source on another subnet, a Docker-bridge source (and a **real request from inside an agent container**), a Colima source, a `::ffff:` form of each are dropped; an on-link private source is served. Host: another IP, `localhost`, a second `Host`, a name not configured: 421. Binding: a list with public, docker0, tailscale and loopback addresses binds only the physical private ones; a public address never binds; an interface change adds and removes listeners. XFF forged: same bucket. Cookies: `orcie_lan_sid` has no `Secure` and is `HttpOnly; SameSite=Strict`; the local, cloud and tailscale cookies don't work here and vice versa; 2 h hard and 20 min idle end. Routes: a local-only route is 404; vault reveal and export download are refused with their codes; the owner without two-step reaches nothing. Link: single use, 10 minutes, this listener only. Members, peers and guests: refused `lan_owner_only`. Secrets: every route in the table refused with `needs_encrypted_connection`, a new route without a class fails a test, the two-step code and the one-time link still work; owner-power actions refused; a cookie ends at 2 h and after 20 min idle. Banner flag in `/api/session`. Mutations: bind `0.0.0.0`, drop the on-link check, drop the Host check, set `Secure`, accept an XFF, allow reveal over LAN, drop a deny-list entry, skip the `::ffff:` unwrap, accept the machine's own address as a source, leave a route unclassified.

## Open questions for the owner
1. Is "owner-power actions refused over plain http" right, or should they ask for a fresh two-step code instead? (Design says refuse: simpler, and a code typed over http can be replayed within its 30 s.)
2. Default port 7787?
