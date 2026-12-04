# Local capabilities: vault, resources, lifecycle, browser

> Sources: shaped by the study, plus the owner's direction.

Status: owner priority ("bootstrap all the local capabilities"). These are behaviour descriptions and lessons, written for building from. Each section ships as its own steps, contract first, with QA's tests.

Order: V (vault) and R (resources and disk) next to L2.1; then LC (lifecycle); the browser (B2 to B4, `agent-browser.md`) continues as planned.

## V. Secrets vault (spec 07.2)

**Behaviour**
- The owner keeps logins in a Passwords panel: service, account, password, optional URL and notes. One entry per service name.
- Each entry lists the agents it is granted to. Default: none. Granting is owner only.
- An agent has two vault tools: `vault list` (the services it may use, never passwords) and `vault get <service>` (account and password, at the moment it needs them). Every `get` is audited and visible to the owner.
- Matching is forgiving where it is safe: service names case-insensitively, and an email with a `+tag` matches the entry for the plain address.
- The agent's instructions tell it to fetch right before use, type the value straight into the form or command, and never write it into chat, files, notes, memory or logs.
- **Redaction:** before any agent output is stored or shown (replies, activity rows, work logs, audit, memory, events, logs), every granted secret is replaced by `[password:<service>]`, longest first.
- **Short secrets (D37):** a password under 8 characters can be stored for the owner's own use but never granted to an agent (`secret_too_short`). Replacing a granted password with a shorter one is refused the same way, so no agent ever holds a short secret; the owner removes the grants first.
- **Redaction is a net, not the wall:** an encoded secret gets past it. What stops exfiltration is QA's rule set for D36 rule 2 (after a `vault get`, web and browser only to the entry's own host; Bash, file writes and `remember` refused; that session never resumed). The panel says this alongside D36 rule 1.
- Refused during a tainted turn (spec 04.5).

**Storage**
- Passwords are encrypted with AES-256-GCM under a key from the same `server.key` as 2FA, with a separate derived key for the vault. Never in logs, never in the repo, never in a release package.
- The panel never shows a stored password again; the owner can only replace it.

**Lessons**
- Redaction catches leaks that instructions alone do not.
- A wrong key must make the vault unreadable with a clear message, never return empty silently.

## R. Resources and disk (spec 02.4)

**Behaviour**
- Presets: small (1 CPU, 2 GB, 10 GB disk), standard (2, 4, 20), large (4, 8, 40). Custom values allowed within bounds.
- Bounds come from the machine: CPU 1 up to the Docker engine's CPUs; memory 1 GB up to what the Docker engine has; disk 2 GB up to what its storage has. Whole cores, whole GB.
- CPU and memory change live, without restarting the agent. Memory under 4 GB warns when the browser is on.
- **Disk quota:** each agent's storage is a size-limited volume.
  - Growing is live.
  - Shrinking needs the agent stopped, and is refused if the agent already uses more than 85% of the new size (the message says the smallest size that would work).
  - An agent without a quota moves into a size-limited volume on its next restart; the old volume stays as a backup until the owner drops it. The copy is checked (file list, sizes) before the switch.
- Usage warnings at 80%, 95% and full, shown to the owner on the agent and in the sidebar.

**Lessons**
- On a Mac, Docker runs in a VM, so the quota has to be enforced inside that VM (a loop-mounted filesystem per agent works). Detect which Docker engine is in use and say plainly when a real quota cannot be enforced; then fall back to the documented limit with monitoring, a warning and a hard stop, as the lead set.
- Every resource change is audited.

## LC. Agent lifecycle (spec 02)

**Hire:** through HR (done), or `POST /api/agents` for the owner.

**Restart and recreate**
- Restart: stop and start the same container; nothing is lost.
- Recreate: build a fresh container from the current image and settings, keeping the agent's storage. Needed after an image update, a disk move, or turning the browser on or off. Waits until the agent reports healthy, and says so if it does not.
- Fleet commands for the owner: check (health of every agent), stats (CPU, memory, disk per agent), logs, restart all.

**Lay-off**
- Owner only, with a typed confirmation of the agent's name.
- Optional archive of the agent's storage to a compressed file in the data folder (mode 600), checked to be non-empty before the storage is removed. Archives are listed and can be deleted by the owner.
- The agent's conversation history stays readable; it becomes "(retired)" (L2.6). Its memory notes move to a retired area, not deleted.
- Its vault grants are removed.

**Lessons**
- Removing storage without a checked archive lost work; the archive check is not optional when an archive is asked for.
- After recreate, wait for health before reporting success.

## B. Browser (see `agent-browser.md`)

Lessons for B2 to B4:
- A browser that ran without its sandbox was the weakest point; the sidecar plan fixes it.
- Taking control must be enforced where commands pass, not only in the UI: while the owner holds control, input, navigation and tab commands are refused with a message telling the agent to wait or ask for help.
- "Active" means a real page command in the last 60 seconds, not setup chatter from the automation tool; otherwise the live view never closes.
- A stale profile lock file left by a crash stops the browser from starting; clear it on start.
- Restart the browser processes with backoff if they crash.
