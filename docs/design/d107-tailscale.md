# D107: Tailscale, the design delta

Author: automapal-backend-dev. Status: design delta for QA review before code. The D107 row in `docs/ARCHITECTURE.md` stays the
spec; this file records only what the row doesn't settle, now that D136 (home-network access) has landed a listener library and
route classes. Owner direction via the commander (2026-12-17): build it as written. The owner can change any default.

## 1. One listener-kind abstraction, shared with D136

Today `server.ts` knows two listeners: local, and public (`isPub(req)`, one `publicHost`). D136 slice 2 (backend-dev-2, in
progress) adds a third kind, `lan`. Tailscale is a fourth, `tailscale`. Rather than a second `isPub`-style set per listener, both
slices use one function, `viaOf(req): "local" | "public" | "lan" | "tailscale"`, set by the listener that accepted the socket
(never from a header), and one table of what each kind means:

| kind | remote level | scheme | Host must be | Origin for writes | client address | route filter |
|---|---|---|---|---|---|---|
| local | no | http | (as today) | `http://<Host>` | socket | all |
| public | yes | https | `publicHost` | `https://publicHost` | tunnel header (as today) | public route list |
| lan | yes | http | a bound LAN IP or the `.local` name | `http://<Host>` | socket | public list minus D136 secret and power |
| tailscale | yes | https | the tailnet name | `https://<tailnet name>` | last `X-Forwarded-For` | public route list |

`via` in `GET /api/session` (D136) carries the kind, so the web knows which one it is on. backend-dev-2 lands `viaOf` and the table
in D136 slice 2; the Tailscale slice adds its row. I'll agree the shape with them by DM before either of us writes it.

## 2. Route classes: the public list, not D136's

`tailscale serve` terminates HTTPS on the tailnet name with a certificate Tailscale issues, and the only plain hop is tailscaled to
`127.0.0.1:<port>` on this same machine. So, unlike the LAN, nothing on the network can read the traffic. The Tailscale listener
therefore uses the **public route list** exactly as L2.5 does: D136's `secret` and `power` classes don't apply there, so vault,
export download, import and approvals work over Tailscale as over the cloud address. Owner two-step is still required for
everything (`2fa_setup_required` / `2fa_required`), and local-only, host-agent, hook and tunnel routes are 404, as the row says.

## 3. Who can reach the loopback port

tailscaled connects from loopback, so the source address proves nothing, and anything else on the machine can connect too: a
local process, or, on Docker Desktop, an agent container through `host.docker.internal` (D121). Such a client can send any `Host`
and `X-Forwarded-For`. That makes it no stronger than a stranger on the tailnet: every request is still remote level and needs the
owner's sign-in and two-step. But a forged `X-Forwarded-For` would give it a fresh rate-limit bucket on every request, so:

- **A listener-wide cap** on sign-in and two-step attempts on this listener (on top of the per-address limits): 30 failures in
  15 minutes locks the Tailscale sign-in for 15 minutes, for everyone, and says so in `orcie public tailscale status`. Rotating
  `X-Forwarded-For` can't get past it.
- D121's host block already drops an agent's connections to the host on Docker Desktop, and Orcie's own VM can't reach the Mac's
  loopback. The tests include a real request from inside an agent container to the loopback port: refused by the block, or, where
  there is no block (Linux, where containers can't reach the host's loopback anyway), never connected.
- The listener binds `127.0.0.1` only, never `0.0.0.0` (a test reads the bound address).

## 4. Funnel stays off, also later

The row refuses `on` when funnel already serves port 443. Funnel can also be switched on afterwards, with Tailscale's own CLI or
app, which would put Orcie on the public internet without the tunnel's checks. So the server reads `tailscale serve status --json`
(no sudo: a status read) every 60 s while Tailscale is on:

- **Funnel on any port that reaches us** (QA on ffb1c190): funnel also serves 8443 and 10000, and a handler on any of them can proxy
  to our port. So the check is every `AllowFunnel` entry whose `Web` handler's proxy target is `127.0.0.1:<our port>` (or
  `localhost:<our port>`), whatever its port. If there is one, the listener answers every request with 503 `tailscale_funnel_on`, the
  owner gets a notice, and `status` says so. It starts answering again by itself once funnel is off. `on` refuses on the same
  rule, not only for 443.
- **Serve no longer points at our port:** Settings shows "Tailscale no longer points at Orcie", and nothing else changes.
- **The status read fails** (CLI missing, denied, timed out after 5 s, or bad JSON): it fails closed (QA on ffb1c190). A request
  arriving proves tailscaled is up, so a failed read can't mean funnel is off. After 2 failed reads in a row (up to about 2
  minutes), the listener answers 503 `tailscale_status_unknown` until a read succeeds. `status` and Settings show why. A fresh
  start reads once before the listener opens.

## 5. The `tailscale` binary and sudo

- **Finding it:** `tailscale` on `PATH`. On macOS, also `/Applications/Tailscale.app/Contents/MacOS/Tailscale`, the App Store and
  standalone apps' CLI. Always run with `execFile` and argument lists, never a shell string.
- **Only the CLI changes serve config.** `orcie public tailscale on|off` runs in the owner's terminal. It first tries the call
  without sudo, which works on macOS and on Linux when the user is tailscaled's operator (`tailscale set --operator=$USER`). Only on
  an access-denied error does it rerun that one call as `sudo tailscale …`, with the terminal attached, so sudo can prompt. The
  server process never runs sudo and never changes serve config; it only reads status (section 4).
- **Recorded in config** (owned by the `orcie` user, as the row says): `{tailscale: {on, port, name}}`. `name` is re-read from
  `tailscale status --json` at each start. A machine renamed in the admin console shows as a mismatch in `status` and Settings
  until `on` is run again, and the listener keeps the old name until then (Host must equal the saved name).

## 6. Sessions and the sign-in link

The session store already binds a session to the host it was made on (`s.host`, C1). A Tailscale session's host is the tailnet
name, so it never works on the local, LAN or cloud address and none of theirs works here. The cookie is `Secure`, host-only and
`SameSite=Lax` (Lax because Google isn't offered there, but the one-time link is a top-level navigation), and it has its own name,
`orcie_ts_sid`. `orcie public tailscale link` mints the same kind of one-time link as `--public`: 10 minutes, single use, valid only on
this listener, and audited as `tailscale.signin_link` (never the link). `Tailscale-User-Login`, `Tailscale-User-Name` and
`Tailscale-User-Profile-Pic` are dropped from every request before the handler sees it, so no later code can start trusting them.

## Slices

1. **Server:** the `tailscale` row in the listener-kind table (after D136 slice 2's `viaOf`), the loopback listener from config, the
   Host, Origin and `X-Forwarded-For` rules, the listener-wide cap, the identity headers dropped, the funnel watch, `public
   tailscale link`, `features.tailscale` and `GET /api/tailscale` (on, name, port, `pointsHere`, `funnel`, `statusUnknown`, `lockedUntil`) for Settings.
   Hook list: `server.ts` auth. Needs the commander's Mac run and a tailnet walk.
2. **CLI:** `orcie public tailscale on|off|status`, the binary search, operator first and then sudo, the funnel and port-busy
   refusals. Unit-tested with a fake `tailscale` binary that records its arguments and answers canned JSON, including a
   funnel-on config, a busy 443 and an access-denied first try. Platform branch (the macOS app path): Mac units.
3. **Web (frontend-dev):** Settings → Connections (beside Home network) shows the tailnet name, whether serve points here and the funnel warning,
   read-only.

## Tests (before code), beyond the row's list

- `viaOf` comes from the accepting listener: a request on the local port with every Tailscale header set is still local.
- With `AllowFunnel` on in the fake status, every route is 503 `tailscale_funnel_on`. With it off again, they answer (mutation: skip
  the watch). The same with funnel on `<name>:8443` proxying to our port (mutation: check 443 only), and nothing happens for a
  funnel on another port that proxies elsewhere.
- Two failed status reads in a row make every route 503 `tailscale_status_unknown`, and one good read ends it. One failed read alone
  changes nothing (mutation: keep answering on a failed read).
- 31 failed two-step codes, each with a different forged `X-Forwarded-For`, lock the listener (mutation: per-address limit only); the
  lock answer names its end time, and the local listener still signs in during it.
- A request carrying `Tailscale-User-Login: <the owner's email>` with no cookie gets the same answer as one without it.
- The bound address is `127.0.0.1`. A request from inside an agent container to that port never reaches the handler.
- A Tailscale session's cookie on the LAN or local listener is not a session there, and the reverse.
- The CLI never calls `funnel`. A test fails if the fake binary ever sees the `funnel` argument.

## Decided (the lead, 2026-12-17; the owner can change either)

1. **The listener-wide cap stays:** 30 failed sign-ins in 15 minutes locks Tailscale sign-in for 15 minutes. Only the owner's own
   tailnet reaches it, and a lock cuts off only the Tailscale address, not the machine or the cloud address. The lock message says
   exactly that ("Sign-in over Tailscale is locked until HH:MM after too many failed attempts. This computer and your cloud address
   still work."), and Settings → Connections shows the lock and when it ends (`GET /api/tailscale` gets `lockedUntil`).
2. **Sign-in is the one-time link** (`orcie public tailscale link`) plus the owner's two-step. Google sign-in through the cloud is a
   later row.
