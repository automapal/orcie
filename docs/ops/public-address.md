# A public address for one Orcie (L2.5, cloudflared)

> **Not used (owner, 2026-12-05):** the owner chose to wait for the Orcie cloud (C0/C1, `docs/design/cloud-connect.md`)
> rather than run this stopgap. The steps stay here for reference; nothing below has been done on the owner's Mac.

This is the stopgap until the Orcie relay (`cloud-connect.md`, C1) exists. It puts one install at a name such as
`app.automapal.com`, through a Cloudflare Tunnel running on the same machine. Nothing listens on a public network port.

## What the server does (main since `154def4`)

- **Its own port:** `orcie public on <name>` makes the next start open a second listener, on 127.0.0.1 and its own port
  (default: Orcie's port + 1). The tunnel points there and nowhere else. A request counts as public only by the port it
  arrived on.
- **Address checks:** Host must be exactly `<name>`, and Origin `https://<name>`. A request without Cloudflare's
  `CF-Connecting-IP` is refused.
- **Allowed routes:** only browser routes. One-time local links, service-token routes, test controls, two-step set-up and
  reset, peers and external agents are 404 there.
- **Two-step:** required. It is set up on the machine's own page first; until then, the public address only says so.
- **Sign-in:**
  - The owner uses `orcie public link`, which makes a one-time link that works only there and lasts 10 minutes, then
    enters the two-step code.
  - Google sign-in on the public address is for the owner only, until members have two-step there too.

## The owner's steps (once)

1. **DNS on Cloudflare.**
   - automapal.com is already on Cloudflare's Free plan.
   - At GoDaddy, set the domain's nameservers to the two that Cloudflare shows for the zone (`dave.ns.cloudflare.com` and
     `meera.ns.cloudflare.com`).
   - Wait until `dig +short NS automapal.com` shows them, which takes minutes to hours.
2. **Approve the tunnel.**
   - Run `cloudflared tunnel login`.
   - In the browser that opens, pick automapal.com.
   - This writes `~/.cloudflared/cert.pem`, which allows creating tunnels for that zone.
3. **Two-step on the local page:** turn on two-step sign-in in Settings at `http://127.0.0.1:<port>`, if it isn't on.

## Then (commander, or anyone on the machine)

```sh
orcie public on app.automapal.com            # tunnel target 127.0.0.1:<port+1>; prints it
orcie restart                                # waits for agents to finish, then opens the public listener
cloudflared tunnel create automapal          # writes ~/.cloudflared/<id>.json
cloudflared tunnel route dns automapal app.automapal.com
```

`~/.cloudflared/automapal.yml`:

```yaml
tunnel: automapal
credentials-file: /Users/<you>/.cloudflared/<id>.json
ingress:
  - hostname: app.automapal.com
    service: http://127.0.0.1:<port+1>       # the public listener only, never Orcie's own port
  - service: http_status:404
```

Run it with `cloudflared tunnel --config ~/.cloudflared/automapal.yml run automapal`, kept alive by a LaunchAgent
(`KeepAlive`), like `orcie autostart`.

**Check:**
- `curl -sI https://app.automapal.com/api/health` returns 200 with `strict-transport-security`.
- `orcie public link` signs in, then asks for the two-step code.
- If the check answers **421** with "this is the local port … point the tunnel at ORCIE_PUBLIC_PORT", the `service:` line
  points at Orcie's own port. Change it to the public listener (`<port+1>`, the target `orcie public on` printed). Orcie's own
  port answers only to `127.0.0.1` and `localhost`, so a misrouted tunnel is refused, never treated as this computer.

## Turning it off

- `orcie public off` and `orcie restart` close the listener.
- `cloudflared tunnel delete automapal` removes the tunnel.
- Delete the DNS record in Cloudflare.
