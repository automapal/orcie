# D127: a Linux desktop per agent (computer use) (design)

Author: automapal-backend-dev-2. Status: proposed (owner request 2026-12-16, relayed by the commander). No code yet; this goes to
QA review first. Shapes: `packages/contract/src/desktop.ts`. It copies `docs/design/agent-browser.md` wherever it can, so the
two features share one threat model.

## What the owner asked

An agent gets its own Linux desktop and drives it with the mouse and keyboard (computer use), so it can run desktop apps.
Off by default per agent.

## Design in one page

- **Sidecar.** One container per agent with the desktop on: Xvfb (1280x800x24, fixed so coordinates are stable), Xfce, a VNC
  server on a unix socket, and a small bridge (like `packages/browser`) that turns tool calls into xdotool and screenshots.
  Same hardening as the browser sidecar: the server's uid:gid, all capabilities dropped, `no-new-privileges`, read-only root,
  its own seccomp profile and AppArmor profile, no Claude or agent token, no `/data`. Its home lives under
  `<data>/desktop/<agent>/home`, never mounted in the agent container. The image has **no terminal emulator** and no package
  manager for the user; the apps in the image are listed in the image's Dockerfile (a browser, an office suite, an editor,
  a file manager). Without a shell the agent's reach is the apps', which is what a person at that desktop would have.
- **Switch.** `desktop` on the agent's settings, owner only, default false, audited `agent.desktop_on` / `agent.desktop_off`.
  On needs `web` on (409 `needs_web`), because egress is the browser's. Off stops and removes the sidecar; the home stays.
  Members cannot set it, and no agent can set it for itself.
- **Tools** (the bridge and the agent's allow-list both name them; never a prefix): `desktop_screenshot`, `desktop_click
  {x,y,button?,count?}`, `desktop_move`, `desktop_drag {from,to}`, `desktop_type {text}`, `desktop_key {keys}`, `desktop_scroll
  {x,y,dx?,dy?}`, `desktop_wait {ms}`. Arguments are structured and checked in the agent service before the bridge sees them
  (integers inside the screen, text at most 2000, keys from a named list, at most 8 in a row, scroll at most 30 clicks, wait
  at most 10 s). The text and keys go to xdotool as arguments, never through a shell. No tool reads the clipboard, runs a
  command, uploads a file or reads a path.
- **Untrusted screen.** Every desktop tool call, screenshot included, taints the rest of the turn, as a browser call does:
  the screen is third-party content the agent reads. In a tainted turn the usual D45 limits apply (no vault, no remember, no
  shell writes, owner-only actions refused). A screenshot is an image result only; the bridge returns no OCR text.
- **Vault.** Both directions, as for the browser: after `vault_get` in a turn every desktop tool is refused
  (`vault_locked`), and a `vault_get` after a desktop call is refused. The browser can at least reach the login's own site
  after a `vault_get`; the desktop has no such allow-list, so after a password nothing on the desktop is reachable at all.
  `desktop_type` and `desktop_key` go with screenshot and click, so a secret cannot be typed into an app. The hook, the CLI allow-list and the bridge each enforce it, so one layer failing is not enough.
- **Egress.** The browser's rules, forced at the **network layer**, because many desktop apps ignore proxy settings and open
  their own connections: the sidecar sits on an `--internal` network with no route out, so a direct connection fails whatever
  an app is configured to do. Proxy settings are a convenience, never the control. The same proxy: an `--internal` per-sidecar network plus the workspace egress proxy
  (`<ws>-browser-egress`, renamed `<ws>-egress` in the implementation), which passes public addresses only; loopback,
  private, link-local, metadata and the host address are refused, DNS goes through the proxy, and refusals are audited. No
  other network, no published port, no host mount, no device (no sound, no USB, no GPU), no X11 or VNC TCP port.
- **Live view and takeover.** Owner routes mirror the browser's (see the contract's comment block): state, take, release {note},
  type {text}, restart, screenshot, live. The live view is raw RFB over `docker exec`, relayed by the server through the same
  `RfbClientFilter` and `RFB_*` lists as the browser, so key, pointer and clipboard messages (4, 5, 6) are dropped unless the
  owner holds control. While the owner holds control **every** agent tool is refused, screenshots too (`owner_has_control`), until the owner hands
  back (QA, as browser help works). **No clipboard bridge** outside takeover: the owner's clipboard reaches the desktop only
  while holding, and the desktop's clipboard never goes back to the page. There is no `vault_fill` and no paste of a secret
  into the desktop. One live view per agent per session (close code 4001).
- **Help.** `request_desktop_help {reason}`, same rules as `request_browser_help`: allowed in a tainted turn but the reason is
  dropped everywhere; one pending request; six a day (`help_limit`); audited `desktop.help`.
- **Audit.** `agent.desktop_on/off`, `desktop.take`, `desktop.release` (never the note), `desktop.restart`, `desktop.help`,
  `desktop.egress_refused`. Tool calls themselves are not audited one by one (a session can be hundreds); the first call of
  a session is, `desktop.session`. Screenshots are not stored.
- **Rate.** At most 120 input calls a minute per agent (`desktop_rate`). The router's per-tool-call charge applies.

## Memory and CPU

| | Limit | Why |
|---|---|---|
| Memory | 3 GB, swap equal (no swap growth) | Xfce about 0.5 GB, one browser or office app 1-2 GB |
| CPU | the agent's CPUs (as the browser) | no extra |
| `--shm-size` | 1 GB | browsers and office suites need it |
| `/tmp` | tmpfs 512 MB | read-only root |
| pids | 512 | a runaway fork stops there |
| Home disk | 2 GB quota | the same disk quota the browser needs (open question 2) |
| Idle | stopped after 30 min with no call and no view | memory is only held while used |

Idle cost is zero: a sidecar exists only while the switch is on and a call or a live view happened in the last 30 minutes;
the next call starts it in about 5 seconds (the first call says "starting" and waits). Worst case per workspace: browser 2 GB
plus desktop 3 GB per active agent, so the workspace's agent cap (D-limits) should count both. The owner sees the numbers
before switching on: "uses up to 3 GB of memory while in use".

## What the sidecar shares

- **With the agent's workspace: nothing.** No bind mount, no shared folder, no file tool either way. The agent's home, its
  credentials, its git helper, `/data` and the Docker socket are never visible in the sidecar. Files cannot move between the
  agent's workspace and the desktop; files in the desktop are untrusted screen content.
- **With the host: only** the desktop's own home, `<data>/desktop/<agent>/home`, and the RFB socket the server execs into.
- Unprivileged container, AppArmor profile, seccomp, no capabilities, no devices.

## Providers

Screenshots come back as images. A model without image input cannot use the desktop: turning it on is refused with
`no_image_input` (and a running desktop is switched off if the agent's model changes to one without), with a clear reason in
the owner's view, not a silent no-op.

## Left out on purpose

No shell, no terminal, no clipboard read, no file upload or download tool, no audio, no screen recording, no sharing of one
desktop between agents, no desktop for member-owned or external agents (D114 hosts included), no persistent apps across a
sidecar stop (the home folder stays, running processes do not).

## Tests before it ships

0. Taint: the first screenshot of a turn, with nothing else before it, taints the turn (tested for every tool).
0b. Egress: an app that ignores the proxy and dials a public address, the metadata address and the host directly gets no
    connection (Linux CI).
0c. Providers: switching on with a model without image input is refused `no_image_input`; changing the model of a running
    desktop's agent to one without switches it off, with the reason shown.
1. Contract: point, key and limit checks (`packages/contract/test/desktop.test.ts`).
2. Agent: every tool refused after `vault_get` and `vault_get` refused after a tool, in the hook, the CLI allow-list and the
   bridge each alone (mutation: remove one layer and one test must fail); a tainted turn after the first call.
3. Server: the switch is owner only, off by default, needs `web`; routes owner only with CSRF and 2FA; the RFB filter drops 4,
   5, 6 unless held; a second live view closes the first; member and agent calls get 404 or 403; audit rows carry no text.
4. Sidecar (Linux CI): the container runs with the stated flags (inspect), cannot reach loopback, the metadata address or
   the host, reaches a public test address only through the proxy, and a hostile page cannot read `/data` or a token.
5. Mac hook run by the commander (the change touches packages/agent and a new sidecar package).

## Open questions for the owner

1. Is 3 GB per active desktop right for the hardware, or should the cap be 2 GB (office apps then fail)?
2. The browser's disk quota is still open (B2); the desktop home needs the same answer. Until then the desktop is held, like B2.
3. Which apps ship in the image? Proposed: Firefox, LibreOffice, a text editor, a file manager, an image viewer. Each is a
   download of the image (size) and a licence to accept.
4. Should the desktop be allowed for agents with `web` off (no egress at all, offline apps only)? Proposed: no, to keep one rule.
