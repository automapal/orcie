# 09 Operations, installation, exposure, resilience

## 1. Install and setup (macOS first)
- **One-command install:** a script that prints what it will do, puts the product in a home folder (overridable), then runs setup.
- **Setup (idempotent, safe to re-run):** checks prerequisites (git, a container runtime, the AI command-line tool, and a terminal multiplexer only if host sessions are wanted), explains each missing one with a fix, asks before installing anything, starts the container runtime, asks the owner which AI providers to use and runs each provider's own interactive sign-in (at least one is required; each token stored as a file of its own, mode 600, in the product's data folder outside the repo, never in the owner's secrets vault of 07.2), asks for the local web port (a default is offered, and setup refuses a port already in use; the web interface binds to loopback only, setup never offers another address, and exposure beyond the machine is only through public mode, 09.3), builds the agent image, starts the server, creates the HR agent. No sudo, nothing deleted.
- Setup ends by printing the local address of the web interface. Providers can be added, listed, re-signed-in and removed later with a command, which runs the same interactive sign-in as setup; removing one asks first and lists the agents that use it. After removal (or when a login expires and is not renewed) those agents fail closed: they take no turns, nothing is rerouted to another provider, and each gets a system notice in its direct message and in every room where a turn for it is refused, until the owner signs in again or moves the agent to another provider.
- Commands: status, up, down, restart (whole stack or server only, waits for idle agents unless forced), logs, autostart on/off (login launch), setup (recreate HR if missing), owner sign-in link, 2FA reset.
- Settings live in one environment file with an allow-list of keys passed to the server and containers. A second isolated stack (trial/tests) uses its own directory, prefix and ports; containers are named with the prefix.
- The server must always start from its own checkout regardless of the shell's folder (guard against running stale code).

## 2. Listeners and exposure
| Listener | Bound to | Who |
|---|---|---|
| UI and API | loopback only | owner browser, CLI, tunnel |
| Agent API | loopback, reached by containers via the host alias | agents with their own tokens |
| Private API (external agents) | a private-network or loopback address only | one trusted remote client |
| Agent service per container | published on loopback, random port | the server with the agent token |
Nothing else is public. Containers publish no other ports.

## 3. Public mode (secure tunnel to one hostname)
- Off unless a public hostname is configured. The server refuses to start in public mode unless: owner email set, tunnel trust on, owner 2FA forced, test-login off, bind loopback, member-sending off or explicitly allowed.
- Host must equal the public name exactly (no port, subdomain, absolute-URI requests, duplicate Host headers); only that name's https origin is accepted for writes and websockets; the forwarded-host header is never trusted.
- Cookies use the `__Host-` prefix, Secure, HttpOnly, SameSite Lax, no Domain, so a sibling subdomain cannot plant a session. Local and public cookies never mix.
- HSTS on the public name; plain-http requests redirected to https (using the tunnel's scheme header only when trust is enabled).
- Local-only paths (service token, owner link, test login) are refused when addressed to the public name.
- Tunnel config: exactly one ingress rule to the loopback UI, then a 404 catch-all; no host-header rewrite; credentials outside the repo, mode 400/600. One documented command stops the tunnel; full rollback steps documented.
- Manual go-live gate: a real pass from outside the machine's network, the live browser under the content policy, a real phone pass.

## 4. Resilience
- **Watchdog:** checks health every 20 s; after 3 failures restarts the server; restarts the tunnel if it is missing in public mode; runs from a copy outside the checkout. A startup-on-boot path is provided (login launch); the tunnel and watchdog must also come back after a reboot (improvement over a manual start).
- Rule for operators and tests: never kill processes by name or pattern; test servers use their own PID file.
- On restart: containers outdated or missing are recreated on their storage; open turns retried from stored state.

## 5. Data and backups
- One local database file (write-ahead log, full-text index), message files, notes, archives, per-agent storage volumes. Directories mode 700. A documented backup and restore procedure and a per-agent archive on lay-off. The database is unencrypted at rest in v1 (documented).

## 5b. Client delivery and status
- The server serves the built web client as static files from one configured folder: only files under it, no traversal or directory listings; any unmatched non-API GET returns the same shell (so conversation ids are not revealed); API paths never return the shell.
- Content security policy is static and same-origin only: no inline scripts or styles, no eval, no nonces; images same-origin; attachments are same-origin forced downloads. Only a short allowlist of raster image types is shown inline, chosen from the file's actual bytes (never the file name or the declared type); SVG and anything else is a download. Every file response carries no-sniff and a sandbox policy. Uploads are owner-only, size-limited (default 25 MB, configurable), and an oversize upload stores nothing. The upload response returns the final file address, the detected content type, name and size.
- A health endpoint returns no data. A status endpoint reports release version and build identifier only. It answers without sign-in only to a request that counts as local: a loopback socket, a local Host header and no proxy or forwarded headers (the same test as the local service token in 04.4). Anything else, including tunnel traffic that arrives from loopback, needs an owner session.

## 6. Audit, logs and observability
- Server log, per-agent logs, an append-only audit log; no secrets in any log. Health endpoint without data.

## 7. Release and CI
- Automated tests on every pull request must pass before merge (unit, integration, black-box probes). Branch protection on the main branch; signed-off commits (DCO).

## 8. Later phases
1. One instance, several real people (current spec).
2. Several workspaces in one server: a separate database and secrets per workspace, memberships per person per workspace, invitations (single use, hashed, expiring), identical 404 for "missing" and "not yours". Written first: two-tenant probe tests.
3. Anyone runs their own instance: egress control for containers, per-tenant browser isolation, cost caps, deletion and export, abuse handling; hosting strangers needs a process or container per workspace.
