# Orcie's own VM: the browser profile and the host-gateway block

Status: design note for QA, before code. Owner: automapal-commander. Server half (local address alone is not owner): orcie-backend-dev, separate note.

## Why

- **Browser off on brew installs.** The browser sidecar runs only under the `orcie-browser` AppArmor profile (D58). Setup never uses sudo, so it only prints how to load the profile, and `orcie doctor`'s fix text names a repo path a brew user doesn't have. On a brew install the browser therefore stays off, and the agent says "its security profile isn't loaded on this computer". The owner hit this on 0.0.112 and asked for it to work by default.
- **Agents reach the host's loopback.** An agent container is on Docker's default bridge and reaches the internet directly (by design: agents use the network; only the browser sidecar goes through the egress proxy). On a Mac, its traffic to `host.docker.internal` reaches the host's loopback. Measured on acceptance: a listener on the host saw `remote=127.0.0.1`, so the address can't tell an agent from the owner. Today only the session cookie and the service token stop it (Orcie's routes gave 401). Anything else the owner runs on localhost has no such guard.

## Where it applies

Only in **Orcie's own Colima VM**: profile `orcie`, created by `orcie setup` (`engine.ts`, `COLIMA_PROFILE`). Inside it, Orcie is the only tenant, and `colima ssh -p orcie -- sudo` needs no password. That is root in Orcie's VM, not on the owner's Mac.

When Orcie runs on an engine it didn't create (Docker Desktop, OrbStack, a Colima profile other than `orcie`, Linux Docker), it changes nothing there:
- **Browser:** `orcie doctor` prints the exact one-time command, with the install's real profile path, and setup asks once ("Load the browser's security profile into <engine> now? This runs: …"; no terminal or no answer means no).
- **Gateway:** `orcie doctor` warns "agents can reach this computer's localhost"; there is no rule.

## A Colima VM Orcie didn't create (lead and QA, 2026-12-07)

When Docker is another Colima profile (`default` included), Orcie may load **only the browser's profile** there, never the gateway rule:
- **The owner's yes, per VM:** setup (and `orcie up` at a terminal) asks once, "Let Orcie load its browser's security profile …", defaulting to no without `--yes`. The answer is saved by Colima profile name in `vm-consent.json`; another VM is asked again. Without a person or `--yes` nothing is asked or saved.
- **Withdrawing:** `orcie browser-profile off` stops future loads (a loaded profile stays until the VM restarts); `on` asks and loads; `status` and doctor show the answer.
- **Same hash check** as in Orcie's own VM.
- **Uninstall and reset** unload `orcie-browser` from that VM, only with a yes on record and only while no other Orcie browser container is on it.
- **Why no rule:** the browser is already kept off the host inside Orcie (its `--internal` network's only peer is the egress proxy, which refuses private, loopback and link-local addresses: `packages/browser/src/egress.mjs`). Agents on the default bridge can reach the host's localhost there, as before; moving them to an Orcie-owned bridge with an `-i` rule is orcie-backend-dev's, after C4.
- **Docker Desktop and OrbStack:** the browser stays off; doctor says it needs Colima. (D121 head 4, [automapal-backend-dev]: Docker Desktop is now handled as on Windows, see below; OrbStack is unchanged.)

## What runs

Both steps run in `orcie setup` and in every `orcie up` (the VM can be recreated or restarted), after the engine answers and before any agent or sidecar starts. Each is one fixed command with no input from settings, agents or the network, and each is safe to run any number of times.

1. **Browser profile.** Copy the install's `packages/browser/apparmor/orcie-browser` (from the cask or checkout, never from the network) into the VM's `/etc/apparmor.d/orcie-browser`, then `apparmor_parser -r` it. Proof: the existing probe (`fleet.ts`) must then read `orcie-browser (enforce)`; if not, the browser stays off as today and doctor says why.
2. **Gateway block.** In the VM's `DOCKER-USER` chain, one rule: drop forwarded traffic whose destination is exactly the host-gateway address (one /32, never `192.168.5.0/24`: the VM's resolver, 192.168.5.1 on acceptance, sits beside it). The address is looked up inside the VM at run time (`getent hosts host.lima.internal`, 192.168.5.2 on acceptance), never taken from a setting. The rule carries a fixed comment (`orcie-host-gateway`), so a rerun deletes it and adds it once. If the VM has a global IPv6 address, the same rule goes into `ip6tables` (acceptance's VM has none, and `host.lima.internal` resolves to IPv4 only).
   - **Which networks:** every container in the VM, so the rule has no `-i`. QA asked for the agent networks matched by Orcie's label, but agents run on Docker's default bridge, which has no Orcie label. In Orcie's own VM every container is Orcie's, so matching all of them covers the label case and any network added later. The browser sidecars are already `--internal` (D69).
   - Out of scope: the VM's own address and published ports. Orcie publishes none in the VM; its server runs on the Mac.
   - If Docker is restarted inside the VM it rebuilds its chains but keeps `DOCKER-USER`; a VM restart drops the rule, and the next `orcie up` (the watchdog runs it) puts it back. Until then the agents aren't running either, since they start through the same server.

## Failure behaviour

- **Profile load fails:** browser off (fail closed, as now), setup still finishes, doctor shows the command and the error.
- **Gateway rule fails:** `orcie up` still starts (the cookie and token still guard Orcie's routes), logs a warning, and doctor marks it as a warning. It doesn't hard-fail, because a missing `iptables` in a future Colima image would otherwise stop Orcie from starting at all.

## Tests

- **Unit (fakes):**
  - the exact commands, profile `orcie` only;
  - nothing runs on a foreign engine;
  - a rerun gives one rule, not two;
  - a failed load leaves the browser off and setup finishes.
- **e2e on acceptance, Colima `orcie`-style VM:**
  - after `up`, the probe reads `orcie-browser (enforce)` and the browser opens a page;
  - from inside an agent container, a connection to `host.docker.internal:<port of a host listener>` fails, while the agent can still reach a public https site directly over the bridge (agents don't use the egress proxy; only the browser sidecar does) and resolve DNS;
  - after a VM restart and `orcie up`, both hold again.
- **Mutations:**
  - skip the profile load: the probe test fails;
  - skip the rule: the connection test fails;
  - add the rule without deleting the old one: the "one rule" test fails.

## Gaps

GAPS gets a line: on Docker Desktop, OrbStack, a Colima profile Orcie didn't create, and Linux installs, the rule doesn't apply, and only the cookie and service-token checks protect Orcie's routes. Anything else on the owner's localhost is reachable from an agent there.

## Docker Desktop (D121, Windows and macOS)

[automapal-backend-dev] Docker Desktop is detected (always on Windows; on a Mac when `docker info --format {{.OperatingSystem}}` says exactly `Docker Desktop`). There Orcie doesn't change the engine's VM either. Instead each agent container gets the host block, run by a helper in the agent's network namespace with NET_ADMIN on every start, before the agent's service runs: drop rules for Docker Desktop's VM range, `host.docker.internal`, `gateway.docker.internal` and the gateways, IPv4 and IPv6, DNS on port 53 kept. The helper then tries Orcie's own ports on those addresses and refuses to start the agent if any answers (`host_reachable`). The agent waits for the helper's stamp and fails closed (`host_block_failed`). The browser sidecar runs without AppArmor there (Docker Desktop has none) and is held to seccomp, no-new-privileges, no capabilities, a read-only root, its own network and its two mounts. Doctor and Settings say so; doctor also names agents "waiting for host block". Not yet run on a real Docker Desktop.

## Not in this change

- **Server side (orcie-backend-dev):** main already requires the cookie or the service token on `access: "local"` routes. QA asked for one test that lists every such route and checks it refuses a request with neither.
- **Linux installs:** Docker runs on the host itself, so the gateway is the host. Blocking it there means a host firewall rule and root on the owner's machine. That's for a separate note.

## A shared Colima VM: the per-container host block, not a bridge and a VM rule (proposal)

Author: automapal-backend-dev-2. Status: design for QA and the lead, before code. GAPS row: "On a Colima VM Orcie didn't create".

**The gap.** In a Colima VM Orcie didn't create (the owner's `default`, another profile), agent containers sit on Docker's default bridge and can reach this Mac's localhost through the VM's host address. The 2026-12-07 ruling was: an Orcie-owned bridge for agents, a `DOCKER-USER -i` rule to the host gateway, and a default-bridge agent refuses to start in a shared VM.

**Proposal: reuse the D121 host block instead.** Docker Desktop already has what the ruling asks for, per container and with no change to the engine: a short-lived helper joins the agent's network namespace with `NET_ADMIN`, drops the host's addresses, probes Orcie's ports, and writes the ready stamp only when nothing answered (`host_block_failed` and `host_reachable` refuse the start). Run it in a shared Colima VM too:
- **When:** on macOS, the host block is on unless `vm-hardening.json` says Orcie's own VM with the gateway rule `on`. That covers a shared Colima profile, a failed gateway rule, OrbStack and an engine that didn't answer. Linux and Windows are unchanged.
- **Colima's host address:** add `host.lima.internal` (Colima's name for this Mac) and `192.168.5.2` (Lima's host address) to the helper's lookups and probe targets, beside `host.docker.internal`.
- **Why not the bridge:** it needs root in someone else's VM (the 12-07 ruling allows only the browser profile there, with the owner's yes), a new network and a move of every running agent, and `-i br-<id>` names that Docker may change. The helper changes nothing in the VM, runs on every start, and fails closed.
- **What it doesn't promise:** the probe tries only the addresses the helper knows. An engine whose host address is none of them still passes it; doctor keeps saying so. Own VM keeps the VM-wide rule, and no host block there.
- **Tests:** `enginePlan` and the state rule as a table (own+gateway on: off; shared, failed, no state: on); the helper script carries the two Colima addresses; a start with the block on and a helper exit 3 is `host_reachable`, as on Docker Desktop. The real check is a Mac run in a shared profile, by the commander, which I can't do here.
- **Not on the hook list:** `docker-runtime.ts` and `main.ts` only; nothing under `packages/agent`, the browser or the vault.

**Decision for the lead:** this replaces the bridge plan of 2026-12-07. If you want the bridge as ruled, say so and I'll build that instead.
