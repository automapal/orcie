# Orcie's own VM: the browser profile and the host-gateway block

Status: design note for QA, before code. Owner: automapal-commander. Server half (local address alone is not owner): orcie-backend-dev, separate note.

## Why

- **Browser off on brew installs.** The browser sidecar runs only under the `orcie-browser` AppArmor profile (D58). Setup never uses sudo, so it only prints how to load the profile, and `orcie doctor`'s fix text names a repo path a brew user doesn't have. On a brew install the browser therefore stays off, and the agent says "its security profile isn't loaded on this computer". The owner hit this on 0.0.112 and asked for it to work by default.
- **Agents reach the host's loopback.** An agent container is on Docker's default bridge (by design: agents use the network). On a Mac, its traffic to `host.docker.internal` reaches the host's loopback. Measured on acceptance: a listener on the host saw `remote=127.0.0.1`, so the address can't tell an agent from the owner. Today only the session cookie and the service token stop it (Orcie's routes gave 401). Anything else the owner runs on localhost has no such guard.

## Where it applies

Only in **Orcie's own Colima VM**: profile `orcie`, created by `orcie setup` (`engine.ts`, `COLIMA_PROFILE`). Inside it, Orcie is the only tenant, and `colima ssh -p orcie -- sudo` needs no password. That is root in Orcie's VM, not on the owner's Mac.

When Orcie runs on an engine it didn't create (Docker Desktop, OrbStack, a Colima profile other than `orcie`, Linux Docker), it changes nothing there:
- **Browser:** `orcie doctor` prints the exact one-time command, with the install's real profile path, and setup asks once ("Load the browser's security profile into <engine> now? This runs: …"; no terminal or no answer means no).
- **Gateway:** `orcie doctor` warns "agents can reach this computer's localhost"; there is no rule.

## What runs

Both steps run in `orcie setup` and in every `orcie up` (the VM can be recreated or restarted), after the engine answers and before any agent or sidecar starts. Each is one fixed command with no input from settings, agents or the network, and each is safe to run any number of times.

1. **Browser profile.** Copy the install's `packages/browser/apparmor/orcie-browser` (from the cask or checkout, never from the network) into the VM's `/etc/apparmor.d/orcie-browser`, then `apparmor_parser -r` it. Proof: the existing probe (`fleet.ts`) must then read `orcie-browser (enforce)`; if not, the browser stays off as today and doctor says why.
2. **Gateway block.** In the VM's `DOCKER-USER` chain, one rule: drop forwarded traffic whose destination is the host-gateway address. The address is looked up inside the VM at run time (`getent hosts host.lima.internal`, 192.168.5.2 on acceptance), never taken from a setting. The rule carries a fixed comment (`orcie-host-gateway`), so a rerun deletes it and adds it once. `DOCKER-USER` covers every bridge, including the agent bridge and the egress proxy's bridge. The browser sidecars are already `--internal` (D69).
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
  - from inside an agent container, a connection to `host.docker.internal:<port of a host listener>` fails, while the agent's normal egress (`curl https://example.com`) still works;
  - after a VM restart and `orcie up`, both hold again.
- **Mutations:**
  - skip the profile load: the probe test fails;
  - skip the rule: the connection test fails;
  - add the rule without deleting the old one: the "one rule" test fails.

## Not in this change

- **Server side (orcie-backend-dev):** the local address and a local Host header are not enough to be the owner. Browsers need the owner's local session cookie, and the CLI needs the service token.
- **Linux installs:** Docker runs on the host itself, so the gateway is the host. Blocking it there means a host firewall rule and root on the owner's machine. That's for a separate note.
