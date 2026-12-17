# D136: home-network (LAN) access (design)

Author: automapal-backend-dev-2. Status: design for QA review before code. Owner direction via the commander; the owner can change any default below.

## What it is
`http://<lan-ip>:<port>` for people on the same home network, off by default. It is a **separate listener at remote level** (like the L2.5 public listener and D107's Tailscale listener): the same request handler tagged with a listener kind, so `isPub`-style checks (remote route list only, no local trust, no host-agent/hook/tunnel routes, owner two-step) apply unchanged. It is not encrypted; everything below is about making that acceptable and visible.

## Commands and setup
`orcie lan on [--port N] [--host <name>]`, `off`, `status`. `orcie setup` asks once: "Who should reach Orcie? This machine only / my home network / anywhere" (the third is the existing public/cloud path). `on` saves `{lan: {on, port, hosts}}` in config and tells a running server (or starts the listener on next start). CLI only; the web never turns it on or off. Settings → Remote access shows the address and the banner state, read-only. Default port: 7787, else the next free of 20; saved, so the address is stable.

## Where it listens
Only on concrete private addresses of this machine, never `0.0.0.0` or `::`: the server reads `os.networkInterfaces()`, keeps IPv4 in 10/8, 172.16/12, 192.168/16, 169.254/16 and IPv6 ULA fc00::/7, and binds each one. A public address is never bound (checked again at bind time; a test lists a public address and sees no listener). Link-local IPv6 (`fe80::`) is out of v1: a browser can't use it without a zone id, so a `Host` for it can't be matched; say so in `status`. Docker, VM and VPN interfaces (docker0, bridge*, utun*, veth*, lo, tailscale) are skipped by name and by being non-physical where the OS says so; `status` lists what is bound and what was skipped. DHCP changes: every 30 s the set is re-read and listeners are added or closed, so a new address needs no restart and a vanished one stops listening.

## Who may connect (three checks, in order)
1. **Source address**: the socket's remote address (IPv4-mapped IPv6 unwrapped) must be in a private range **and on-link** for the address it connected to: `(src & mask) == (local & mask)` with that interface's mask. Anything else (a public address, a router's port forward, a Docker or VM container reaching the host's LAN address from its bridge, another subnet) is destroyed at connect, no response, counted. The on-link rule is what keeps Orcie's own agent containers (private bridge addresses) out of the owner's login page.
2. **Host header**: exactly one `Host`, equal to a bound LAN IP (+ port) or the configured name (`--host`, default the machine's `.local` name), else 421. This is the DNS-rebinding guard.
3. **Routes and sign-in**: the remote route list; owner two-step required (`2fa_setup_required`/`2fa_required`); writes need `Origin` equal to `http://<an allowed Host>`.
The client address for rate limits is the socket address only. There is no proxy, so any `X-Forwarded-For` is ignored (a test: a forged one changes nothing).

## Cookies and sign-in over plain HTTP
A `Secure` cookie can't be set over http, so this listener has its own session cookie `orcie_lan_sid` (no `__Host-` prefix): `HttpOnly`, `SameSite=Strict`, host-only, `Path=/`, not `Secure`, a shorter life (8 h, no sliding) than other listeners, and never accepted on another listener (and theirs never here). Sign-in is a one-time link from `orcie signin --lan` (10 minutes, single use, valid only on this listener) then the two-step code. Google is hidden (the cloud's `redirectOk` knows only the cloud name). Members sign in with D109 passwords **only if the owner turns on `orcie lan members on`** (default off): a password typed over plain http can be read by anyone on the network, so the default is owner-only on the LAN; with it on, the sign-in page says so.

## What the user sees
On every page of this listener a fixed banner: "Not encrypted: anyone on this network can read what you see and type here." It is not dismissable. The web reads the listener kind from `GET /api/session` (`via: "lan"`). A vault password is never shown over this listener (the reveal route refuses on a non-encrypted transport, `needs_encrypted_connection`), nor is a download of an export bundle offered (D131): both are refused with a named code and a line saying to use the machine itself or an encrypted address. Browser live view and uploads work as on the public listener.

## Audit and limits
Audited: `lan.on`, `lan.off`, `lan.signin_link` (who, the address, never the link), and 421/dropped counts surfaced in `orcie lan status` (not one audit row each). Rate limits as the public listener, per socket address. HTTPS (self-signed or mkcert, which also allows `Secure` cookies and drops the banner) is a later slice.

## Slices
1. `lan-listener.ts`: interface selection (ranges, skip list), on-link and source check, Host check, the re-read loop. Pure and unit-tested with fake `networkInterfaces` and fake sockets.
2. Server: the listener kind in the handler, cookie, banner flag in the session, refused routes (vault reveal, export download), config, CLI `on|off|status` and `signin --lan`.
3. `orcie setup` question and Settings read-only line (frontend).
Hook list: none by name, but the listener touches `server.ts` auth; the commander walks it on a real network (a phone on Wi-Fi, a container, a port forward).

## Tests
Source: a public source, a source on another subnet, a Docker-bridge source, a v4-mapped v6 source are dropped; an on-link private source is served. Host: another IP, `localhost`, a second `Host`, a name not configured: 421. Binding: a list with public, docker0, tailscale and loopback addresses binds only the physical private ones; a public address never binds; an interface change adds and removes listeners. XFF forged: same bucket. Cookies: `orcie_lan_sid` has no `Secure` and is `HttpOnly; SameSite=Strict`; the local, cloud and tailscale cookies don't work here and vice versa; 8 h hard end. Routes: a local-only route is 404; vault reveal and export download are refused with their codes; the owner without two-step reaches nothing. Link: single use, 10 minutes, this listener only. Members: password sign-in refused by default, allowed after `lan members on`. Banner flag in `/api/session`. Mutations: bind `0.0.0.0`, drop the on-link check, drop the Host check, set `Secure`, accept an XFF, allow reveal over LAN.

## Open questions for the owner
1. Members on the LAN: off by default (above). OK?
2. Should the vault reveal and export download stay refused over plain http, as designed?
3. Fixed default port 7787: OK, or another?
