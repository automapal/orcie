# #642: agents use the owner's Claude Code skills and MCP connectors (design)

Author: [automapal-orcie-be-4]. Status: proposed (lead #230, issue #642). This is a design note only. No code lands until the lead
and QA approve it. Related: D29 (default deny), D30 (taint), D32 (tool limits), D37 (egress after `vault_get`, lead #232),
D39 (hooks), D62 (browser sidecar), D114 (host agents), D152 (read-only Orcie dirs), C3 and D81 (restricted turns).

## What the owner asked

The owner already has Claude Code skills (`SKILL.md` folders) and MCP servers ("connectors") set up on their own machine. They want
their Orcie agents to use them without rebuilding each one inside Orcie. Agents must not get a way around the tool gate, the
vault or taint along the way.

## What exists today, and the gap

- **Container agents load nothing of their own.** `claudeArgs` (`packages/agent/src/claude.ts`) passes `--setting-sources ""`.
  Only `/etc/claude-code/managed-settings.json` applies: the D39 PreToolUse and PostToolUse hooks. `--strict-mcp-config` and
  `--mcp-config` name only `orcie` (`/app/dist/mcp.js`) and, with the browser on, `browser` (`browser-pipe.js`).
- **There are three tool layers, and each one denies by default.** (1) `--allowedTools`: `CLAUDE_BUILTIN_TOOLS` (Read, Write,
  Edit, Glob, Grep, Bash, ToolSearch), the vault tools, plus web and browser tools when those are on. There is no `Skill`.
  (2) The agent service's local rule, `toolAllowed`/`ALLOWED_TOOLS`, which the hook checks before anything else. (3) The
  server: `createToolGate` (`domain/tool-gate.ts`, D30/D32) and `vault-egress.ts` `decide()` (D37). An unknown `mcp__x__y` tool
  name is refused at all three layers today.
- **Restricted turns** (C3 peers, D81 guests) run with `--tools ""`, an empty `--strict-mcp-config` and
  `--no-session-persistence`. They are built from nothing, so they can't pick up anything a normal turn gets.
- **Host agents** (D114, `adapters/host-tmux.ts`) run Claude Code on the owner's Mac with their own `CLAUDE_CONFIG_DIR`
  (`<dir>/config`), not the owner's `~/.claude`. They use `--strict-mcp-config` with a fresh 0400 `mcp.json` that names only
  `orcie`.
- **Profile "skills"** (`profile.ts`, `self_update`) is a free-text line in the agent's profile. It is not Claude Code skills,
  and this design does not touch it.
- **The pinned CLI (2.1.335 when written; 2.1.358 now) can already do what we need.** `--plugin-dir <path>` loads a plugin, including its `skills/`, for
  one session only, with no install and no settings file. `--disable-slash-commands` turns every skill and command off.

Taken together, nothing the owner set up reaches an agent, and the only way in today would be to have the agent write files
into its own `/data/.claude`. That is the path this design keeps closed (see below).

## The idea in one paragraph

The server runs as the owner on the owner's box, so it can read the owner's Claude Code folders. The owner picks skills and MCP
servers per agent in the UI. **Skills** are copied, once and on request, into a read-only snapshot that only Orcie can write.
That snapshot is mounted into the agent's container and loaded with `--plugin-dir`, and only the skill files are kept.
**MCP connectors never run inside the agent's container.** Remote (http) connectors are called by the server. Local (stdio)
connectors run in a per-agent connector sidecar, the same way the browser sidecar works. Either way the agent sees them through
an Orcie bridge, under the same tool names the owner's Claude Code uses (`mcp__<server>__<tool>`). Each tool the owner ticks is
added to all three gate layers. Connector tools are treated like web tools: refused after `vault_get`, refused in tainted
turns, and their output taints the turn. Secrets come from the vault and never enter the agent's container.

## 1. Where they are read from

All reads happen on the server, only when the owner opens the picker or presses Refresh. They are never read at turn time, and
never from inside a container.

| Kind | Source on the owner's box | Notes |
|---|---|---|
| User skills | `~/.claude/skills/<name>/SKILL.md` and that folder | `CLAUDE_CONFIG_DIR` is honoured if the owner sets it |
| Plugin skills | `~/.claude/plugins/…/<plugin>/skills/<name>/` for installed, enabled plugins | Only the `skills/` part (see §2) |
| Project skills | `<folder>/.claude/skills/<name>/` for a folder the owner names | The owner names the folder, so no scan of the disk |
| User MCP servers | `~/.claude.json` `mcpServers` (and its per-project `projects.<path>.mcpServers`) | Read-only parse; the file is never written |
| Project MCP servers | `<folder>/.mcp.json` | Same as above |

The server does **not** read:
- **claude.ai connectors** (the ones set up on the web account). They are tied to the claude.ai login and are not reachable
  through Orcie's API key or tunnel. The picker lists them as "set up on claude.ai: add it here as a remote connector" when the
  owner gives its URL (open question 1).
- **Any agent's `/data/.claude`.** The agent can write it, so it can never be a source, even for "the skills this agent already
  has". An agent that wants a skill writes a runbook or asks the owner, as it does today.
- **Credentials, `settings.json` permissions and hooks, or `env` blocks.** Only skill files and MCP server definitions are read.
  An MCP server's `env` and `headers` are read as **names only**. Their values are shown to the owner once, as "found a value
  for `NOTION_TOKEN`: save it to the vault?". They are never stored outside the vault (§2.2).

## 2. What is copied into the container

### 2.1 Skills

- **Copy, don't mount the owner's folder.** On "Add" or "Refresh", the server copies the picked skill folders into
  `<dataDir>/skills/<agentId>/<snapshot>/` in plugin layout:
  `.claude-plugin/plugin.json` (written by Orcie, named `orcie-skills`) and `skills/<name>/…`. The snapshot id is the SHA-256
  of the content. A Refresh makes a new snapshot and the old one is deleted after the next start. A later change on the owner's
  side never reaches an agent silently. The owner sees the diff (files added, changed and removed) and confirms it.
- **What is kept:** regular files under each skill folder. **What is dropped:** symlinks (never followed), devices and FIFOs,
  anything outside the skill folder, and from a plugin every part that is not `skills/`. That means `hooks/`, `.mcp.json`,
  `agents/`, `commands/`, `settings.json`, LSP and output-style entries are all dropped, because a plugin hook or MCP entry
  would run in the container with the CLI's trust. Limits: 200 files and 5 MB per skill, 50 skills per agent, and every name
  must match `^[a-z0-9][a-z0-9-]{0,63}$`. A skill over a limit is refused by name, never cut.
- **In the container:** the snapshot is mounted read-only at `/opt/orcie-skills` (a bind mount of the snapshot folder, the same
  way the host-block marker is mounted, `readonly`). It is added to `SUDO_RO_DIRS`' logic for D152 containers, so root in a sudo
  container can't change it. `claudeArgs` adds `--plugin-dir /opt/orcie-skills` only when the turn's `RunInput` says the agent
  has skills (a new field, `skills: true`). The container is recreated when the snapshot changes (a label, like
  `BROWSER_LABEL`).
- **Scripts inside skills** (`scripts/*.py`, etc.) are files, run the way any file is run: by the agent through `Bash`. That
  goes through the existing hooks, the D30 taint rules and D37. A skill grants no tool by itself. The frontmatter's
  `allowed-tools` may let the CLI skip its own prompt, but the PreToolUse hook still decides every call, and the hook allows
  only on the server's explicit allow (`pretool-hook.ts`). A test checks this (§5, slice 1).
- **Host agents** get the same snapshot as a 0500/0400 folder under `<dir>/skills/<snapshot>` and `--plugin-dir` in
  `host-tmux.ts`. Their `CLAUDE_CONFIG_DIR` stays their own.

### 2.2 MCP connectors

Nothing from an MCP server definition is copied into the agent's container. There are three reasons:
1. A stdio server started inside the container runs as uid 1000 next to the agent. Its environment, and so its token, can be
   read from `/proc/<pid>/environ`.
2. A server definition holds a command line. Running the owner's command line inside a container the agent controls lets the
   agent swap the binary under it (`/data/.npm-global/bin` is on the PATH and writable).
3. The vault rule is that a secret leaves the vault only through `vault_get`, into a turn that D37 then holds.

Instead:
- **Remote connectors (http or sse):** the server is the MCP client. It holds the URL from the definition and the auth header
  built from the vault entry the owner mapped. It calls the connector only on behalf of a gated tool call. That is the same
  path as `orcie` tools: the turn's stream carries the call to the server, the server runs it, and the result comes back on
  `/toolresult`. The agent never sees the URL's token or the header.
- **Local connectors (stdio):** a per-agent **connector sidecar** container. It is built like the browser sidecar (D62): its
  own network, no `/data` mount, and no agent environment. It starts each server from the owner-approved command, with the
  env values the server reads from the vault at start. The commands run from an image Orcie builds (Node and Python with
  `npx`/`uvx` available). The server definition is pinned as the owner approved it: command, args, and the names of env
  values. The agent's container reaches the sidecar only through the server, as with remote connectors. A connector that needs
  the owner's files (for example a filesystem server) is refused in slice 3 (open question 3).
- **What the agent's container gets:** one extra `--mcp-config` entry per connector, all served by the Orcie bridge:
  `{"<server>": {"command": "node", "args": ["/app/dist/mcp.js"], "env": {ORCIE_TOOL_URL, ORCIE_TURN_TOKEN,
  ORCIE_CONNECTOR: "<server>", ORCIE_TOOL_ALLOW: "<ticked tools>"}}}`. The bridge lists only the ticked tools, with the
  schemas the server got from the connector at the last Refresh. So the CLI shows `mcp__<server>__<tool>`, the same name a
  skill written for the owner's Claude Code expects. The names `orcie` and `browser` are reserved, as is any name not matching
  `^[a-z0-9][a-z0-9_-]{0,31}$`. A full tool name over 64 characters is refused at pick time.

## 3. What the tool gate allows

| | Skill tool | A ticked connector tool | An unticked or unknown connector tool |
|---|---|---|---|
| `--allowedTools` | `Skill`, when the agent has skills | its exact `mcp__<server>__<tool>` | not listed |
| Agent `toolAllowed` (hook, layer 2) | allowed when `RunInput.skills` | allowed when in the turn's `connectorTools` list | refused |
| Server tool gate (D30, D32) | allowed; not gated | **gated**: refused in a tainted turn (as web and browser are); D32 timeout 60 s, args 64 KB | refused |
| After `vault_get` (D37, lead #232) | allowed: `Skill` is added to `NATIVE_SAFE` (it loads read-only text, no egress) | **refused**: connector calls are egress. `decide()` already refuses an unknown `mcp__x__` name, and that stays as is | refused |
| Output | not tainting (the owner's own files) | **taints the turn** (an email, a page, a ticket is outside text), and goes through the vault redactor before the model sees it | — |
| Activity line | `Skill "<name>"` (the name is checked against the snapshot's list) | `<server>.<tool>`, name only, no arguments | — |
| Restricted turn (C3, D81) | none: no `--plugin-dir`, plus `--disable-slash-commands` as a backstop | none: the empty `--strict-mcp-config` stays | — |
| Limited provider (DeepSeek, OpenRouter), not relaxed | skills yes (they are text) | no: connectors hold vault secrets, the same rule as `held` | — |

Some rules that follow from this:
- **Default deny.** On Refresh, every tool of a connector starts unticked. A connector the owner adds later is off until it is
  ticked for each agent.
- **Per-tool, not per-server.** The owner can tick `search` and leave `create_page` off. In the picker, each tool's MCP
  annotations (`readOnlyHint`, `destructiveHint`) are shown next to it. They are hints from the connector, so they are shown
  and never trusted for gating.
- **The server re-checks the list at call time.** The bridge's `ORCIE_TOOL_ALLOW` only decides what is listed. The server
  refuses any call to a tool not in the agent's current ticked set, even if the container is stale.
- **Audit.** `connector.called` records the agent, server, tool, outcome and time. Arguments and results are never recorded.
  The other audit events are `skills.snapshot` (agent, snapshot hash, file count) and `connector.added`, `connector.removed`
  and `connector.tools_changed` (owner, agent, server, tool names).

## 4. Owner UI

- **The agent's edit form** (`apps/web/src/EditProfileForm.tsx`, next to web and browser) gets a **Skills and connectors**
  section. It is owner only, and it is hidden for members and for agents on a restricted runtime.
  - **Skills:** a list of the skills found (§1). Each shows its name, its `description` line from the frontmatter, its source
    (user, plugin `<name>`, or folder), and its file count and size. Each has a checkbox, a **Refresh** button that shows the
    diff before it applies, and "Add a folder" for project skills.
  - **Connectors:** a list of the servers found. Each shows its name, transport, and command or host. Env and header names are
    shown, never values. **Connect** probes the server once (through the sidecar or the server) and lists its tools with
    checkboxes, all off. **Secrets:** each env or header name is mapped to a vault entry: an existing one, or "save the value I
    found" (shown once, masked). A connector with an unmapped secret can't be turned on.
- **One Settings page "Connectors"** lists every connector and which agents use it. Removing a connector there removes it from
  all of them.
- **Routes:**
  - `GET /api/local/skills` and `GET /api/local/mcp`: owner session with two-step, the same bar as D131 export.
  - `PUT /api/agents/:id/skills` (the picked names, which makes a snapshot).
  - `PUT /api/agents/:id/connectors` (server, ticked tools, vault mapping).
  - `POST /api/connectors/:name/refresh`.
- **What the agent is told:** CLI_TOOLS_NOTE gains one line listing the connector tools and the skill names it has, so the agent
  doesn't have to guess.

## 5. Slices

1. **Skills for container Claude agents.**
   - Read, snapshot, and the read-only mount. `--plugin-dir`, `Skill` added to all three layers, `NATIVE_SAFE`, restricted-turn
     backstop, UI list and routes.
   - Tests: a snapshot drops `hooks/`, `.mcp.json` and symlinks. Limits refuse. A restricted turn's args carry no
     `--plugin-dir`. `Skill` passes after a get. A skill whose `allowed-tools` lists `WebFetch` on an agent without web is still
     refused by the hook. The agent can't write `/opt/orcie-skills` (a sudo container too).
2. **Remote (http) connectors through the server.**
   - Bridge entries, per-tool ticks, vault mapping, gate rules (§3), output taint, audit.
   - Tests: an unticked tool is refused at the server even if the bridge lists it. A connector call after `vault_get` is
     refused. A tainted turn refuses it. The header never appears in the container's args or env.
3. **Local (stdio) connectors in a connector sidecar.**
   - Sidecar image and start, pinned command, env from the vault, the stale-container check.
4. **Host agents and other runtimes.**
   - Host agents: the same snapshot through `--plugin-dir`, and the bridge entries in their `mcp.json`.
   - Codex and Gemini: bridge entries in `mcp_servers` and `mcpServers` (the bridge is ours, so the gate is the same). Skills
     for them: open question 4 (#855).

Each slice is on the hook list (`packages/agent`, vault code), so the lead does the Mac hook run for each one.

## 6. Failure modes

- **The owner's skill folder changes or disappears.** The agent keeps its snapshot. The picker marks it "changed on your
  machine" or "gone" and offers Refresh or Remove. It never syncs on its own.
- **A skill tells the agent to do something it may not do** (call a web tool, read the vault). This is text, like any prompt.
  Every call still goes through the gate. A skill is the owner's own file, so it does not taint, but tool results do.
- **A malicious plugin ships a hook or an MCP entry.** These are dropped at copy time (§2.1). A test pins the kept set.
- **A connector hangs or is slow.** The D32 timeout applies, and the call fails with "connector `<name>` did not answer".
  Three timeouts in a row turn it off for that agent until the owner presses Connect again. The owner gets one notice.
- **A connector returns a secret** (it echoes its token, or a page holds one). The vault redactor runs over the result before
  the model sees it, and the output taints the turn.
- **A connector's tool list changes upstream.** New tools stay unticked. A removed tool is dropped from the agent's set and the
  owner is told. A changed schema is shown on the next Refresh. Until then the server sends the call with the old schema and
  passes back the connector's error.
- **The sidecar can't start** (no image, Docker down). Its tools are not listed for that turn, and the agent is told once why.
- **The server isn't running as the owner** (a service account, or the Linux box). `~/.claude` then isn't the owner's. The
  picker shows "no Claude Code setup found for this user", and the "Add a folder" path still works.

## 7. Open questions (for the lead and owner)

1. **claude.ai connectors.** Should we offer them at all? We can only add one as a plain remote connector if it has a public MCP
   URL and a token the owner pastes into the vault. OAuth connectors need an Orcie OAuth client per provider, and that is out
   of scope here.
   **Answered (#642 close-out):** no separate claude.ai offer. A connector with a public MCP URL and a token is added as a plain
   remote connector (slice 2), with the token mapped from the vault. OAuth-only connectors are not built (§9).
2. **Do skill outputs ever taint?** This design says skills don't, because they are the owner's files, while connector results
   always do. Should the owner be able to mark one connector "trusted output", for example their own internal docs server?
   I propose no in slice 2, and revisit after use.
3. **Connectors that need the owner's files** (filesystem, git on the Mac). Should they be refused, or run with a read-only
   mount of one folder the owner names? I propose refusing them in slice 3, because the agent already has its own
   workspace.
4. **Skills for Codex and Gemini.** Codex reads `~/.codex/skills` in recent versions and Gemini has extensions. Should we copy
   the same snapshot into their layout, or keep skills Claude-only for now?
   **Decided (#855, lead #297): the same snapshot, in each CLI's own layout,** under the same rules as Claude: the copy drops
   `hooks/`, `hooks.json` and `.mcp.json` and skips links, it is read-only (files 0400, folders 0500), and a restricted turn
   loads nothing (both runners refuse it before anything is copied). The server mounts the snapshot read-only at
   `/opt/orcie-skills` for every image.
   - **Codex** (0.174): the turn's skills are copied to `$CODEX_HOME/skills/<name>/` before every start, after the old folder
     is removed (whatever the agent put there). Codex lists them to the model and the model reads one through `exec`, so no
     new tool is gated. With no skills there is no folder. 0.174 also loads `$HOME/.agents/skills` and
     `<cwd>/.agents/skills` (measured; not the parent's, not `$HOME/.codex/skills`): both are removed before every start, and
     the turn is refused if either is still there (`codex.test.ts`, stand-in and real CLI).
   - **Gemini** (0.73): the turn's skills are the one extension `.gemini/extensions/orcie-skills` in the agent's Gemini home,
     with our own manifest (name and version only: no MCP servers, hooks or context). Before every start
     `.gemini/extensions`, `.gemini/skills` and `.agents/skills` are removed. The model loads a skill with the CLI's
     `activate_skill` tool. That tool is in `tools.core` and `tools.allowed` only on a turn with skills (the headless policy
     denies it otherwise); the BeforeTool hook still asks the service, which allows it only for a name in the turn's list
     (the CLI also has bundled skills). Measured with the real CLI against a mock API (`gemini.test.ts`).
   - **Gaps:** (a) Gemini skills in the agent's workspace (`<cwd>/.gemini/skills`, `<cwd>/.agents/skills`) are not
     removed (Codex's are). The agent can only write its own text there, and `activate_skill` is still allowed only for
     the owner's names. (b) The agent could plant `.gemini/policies` in its home; the hook still decides every call. (c) After
     a `vault_get` the server refuses `activate_skill` (it is not on the D37 safe list): a Gemini agent can't load a skill for
     the rest of that turn. This fails closed, and Gemini has no `vault_get` outside relaxed mode anyway.
5. **Is `--plugin-dir` honoured with `--setting-sources ""` on 2.1.335?** The help text says it loads a plugin for the session
   with no install. A one-line check in the image settles it before slice 1. If it isn't honoured, the fallback is
   `--setting-sources` unchanged plus `--add-dir /opt/orcie-skills` with a `.claude/skills` layout, which must be checked to
   load no other project settings.
6. **Should `Skill` be gated in a tainted turn?** It only loads text, but a tainted turn could pick a skill that runs scripts.
   The scripts still go through `Bash` and the gate, so this design says no.

## 8. What this does not change

- No change to D29: there is still no bypass flag, and the deny is by default at each layer.
- No change to D37 (lead #232): after `vault_get`, only `request_browser_help` and the existing safe lists pass, and connector
  tools do not.
- No change to D30: every tainting rule stays, and connector output is added to it.
- No change to restricted turns (C3, D81), which stay empty.
- The agent's own `/data/.claude` is never a source, and the agent gets no tool to add skills or connectors to itself.
- No new outbound path from the agent's container. Every connector call goes through the server.
- Profile "skills" text stays as it is.

## 9. Not built (by decision, #642 close-out)

- **HR doesn't pick real skill folders.** `hire_agent` keeps the profile "skills" text (§8); only the owner picks skill folders,
  in Settings → Skills or the agent form.
- **No team-level connectors.** Connectors are ticked per agent. Team-level ones come only if the owner asks.
- **No claude.ai OAuth connectors** (open question 1). A connector with a public URL and a pasted token works as a remote
  connector.
- **Gemini skills: workspace skill folders are not cleared** (Codex's are) (open question 4, gaps (a) to (c)). They hold only
  text the agent wrote itself, and every tool call still goes through the gate.

## 10. #1364: workspace MCP endpoints, per-tool read/write permissions, OpenAPI adapter

Author: [automapal-orcie-be-2]. Status: proposed (lead #400 and #401, issue #1364, owner #1862, approved in #1866). Design only:
no code lands until the owner reviews this. After that it splits into be and fe PRs, each with a test that fails on main.
It extends §1 to §9 and replaces two §9 decisions: "no OAuth connectors" (now 10.1) and "ticks are the only permission" (now 10.2).

### 10.0 What changes, in one paragraph

Today a connector comes from the owner's `~/.claude.json` (§1) or a URL passed to the refresh route, and an agent either has a
tool ticked or not. After #1364: (1) an owner adds an MCP endpoint in the UI with a URL plus a vault token or an OAuth sign-in,
with no `~/.claude.json`; (2) every tool has a `read` or `write` label, ticks can be limited to who may trigger them, and write
tools can need the owner's approval for each call; (3) an owner can import an OpenAPI spec, pick operations, and Orcie serves
them as an MCP connector. A guide tells customers' developers how to expose their own MCP endpoint. Everything in §8 still holds:
default deny, no connector tools after `vault_get` (D37), connector output taints the turn (D30), restricted turns stay empty.

### 10.1 Workspace endpoints (URL + vault token or OAuth)

**UI.** Settings → Connectors → "Add endpoint": name, `https` URL, auth = none | header token | OAuth. A header token is a header
name plus a vault entry the owner picks or creates in the same form (the value never travels back to the browser). Saving
lists the tools (the same `tools/list` paging as refresh) and shows each tool's label (10.2) before the owner ticks anything.
Connectors from `~/.claude.json` keep working and show `source: config`.

**Server client rules (same as #642, plus one).** No redirects (`redirect: "error"`, also on every OAuth endpoint),
`MCP_LIMITS` on everything, secrets only in the vault and read at call time (`mcpHeaders`), output taints the turn and goes
through `redactor.quiet`. New: **private-address guard.** A URL added in the UI (or imported from OpenAPI) is resolved before
each call and refused if any address is unspecified or "this network" (`0.0.0.0/8`, `::`), loopback (`127.0.0.0/8`, `::1`), link-local
(`169.254.0.0/16` incl. 169.254.169.254, `fe80::/10`), private (RFC 1918, ULA `fc00::/7`), CGNAT `100.64/10`, multicast
(`224.0.0.0/4`, `ff00::/8`), broadcast `255.255.255.255`, or the Orcie host's own addresses. IPv4-mapped and -compatible IPv6
(`::ffff:a.b.c.d`, also written in hex) and NAT64 `64:ff9b::/96` are unwrapped and checked as the IPv4 address; the socket connects to the address that was checked (no second lookup),
so DNS rebinding can't swap it. Config-sourced connectors keep today's behaviour (the owner wrote that file on their machine);
a workspace setting `mcp.allowPrivate` (owner only, default off, audited) lets an on-prem endpoint through.

**OAuth (MCP authorization spec: OAuth 2.1 + PKCE).**
1. The owner clicks "Sign in". The server fetches the protected-resource metadata (`/.well-known/oauth-protected-resource`,
   or the `WWW-Authenticate` hint from a 401), then the authorization-server metadata. Every fetch: https, no redirects,
   size-limited, private-address guard.
2. Client: dynamic client registration if offered; otherwise the owner pastes a client id (and secret, stored as a vault entry).
   The redirect URI is the Orcie server's `/api/mcp-oauth/callback`.
3. The server makes `state` (random, 32 bytes, single use, 10 minutes, bound to the owner's session and the connector name) and
   a PKCE S256 verifier, both kept server-side, and opens the authorize URL in the owner's browser (a new tab, not an agent
   browser).
4. The callback checks `state`, session and issuer (`iss` if present), exchanges the code, and stores the access and refresh
   tokens as vault entries `mcp-oauth/<name>/access` and `.../refresh` (`full_owner_only`, never granted to agents).
5. At call time the server adds `Authorization: Bearer <access>`. On 401 or expiry it refreshes once (single flight per
   connector), stores the new pair, retries once. If refresh fails the connector shows "sign in again" and calls are refused
   with `connector needs sign-in`; nothing is retried in a loop.
Tokens never enter a container, a turn, a log or an audit line. `resource` (RFC 8707) is sent so a token is bound to this
endpoint.

**Data model** (`mcp_connectors`, migration adds columns with defaults, so old rows read as today):

| column | type | meaning |
|---|---|---|
| `source` | `config` \| `workspace` \| `openapi` | where it came from; only `workspace`/`openapi` can be edited in the UI |
| `auth` | JSON `{kind:"none"}` \| `{kind:"header"}` (uses existing `headers`) \| `{kind:"oauth", issuer, clientId, clientSecretEntry?, scopes[], accessEntry, refreshEntry, expiresAt}` | how calls are signed |
| `added_by` | person id | who added it (audit, list view) |
| `allow_private` | 0/1 | set only when the workspace switch is on, re-checked at call time |

**Routes** (all owner only, second step, CSRF, like today's):
- `POST /api/mcp-connectors` `{name, url, auth}`: create a workspace endpoint, list tools. 409 `name_taken`, 400 for name rules
  (`CONNECTOR_SERVER`, `RESERVED_CONNECTORS`), 400 `private_address`.
- `PATCH /api/mcp-connectors/:name` `{url?, auth?}`: a URL change at a new origin drops stored header mappings and OAuth
  tokens (same rule as refresh: secrets are reused only at the same origin).
- `POST /api/mcp-connectors/:name/oauth/start` → `{authorizeUrl}`; `GET /api/mcp-oauth/callback?code&state` → closes the tab,
  the UI polls `GET /api/local/mcp`.
- Existing: `POST .../refresh`, `DELETE /api/local/mcp/:server` (also deletes the connector's `mcp-oauth/*` vault entries).

**Audit:** `connector.added` (now with `source`, `auth.kind`, never the token), `connector.oauth_signed_in`,
`connector.oauth_refresh_failed`, `connector.private_allowed`.

### 10.2 Per-tool read/write labels and permissions

**Label.** Each tool gets `label: "read" | "write"`:
- Default from annotations: `readOnlyHint: true` and not `destructiveHint: true` → `read`; anything else, including no
  annotations → `write`. Unknown is write.
- OpenAPI tools: `GET`/`HEAD` → `read`, everything else → `write`.
- The owner can override either way in the tool list. The override is stored and wins over later annotations. If a refresh
  changes a tool's annotations or schema, a `read` that came from annotations falls back to `write` until the owner looks
  again (`connector.tools_changed` already flags the change).
Annotations still are not trusted for *allowing* anything (§3): they only pick a default, and the default for doubt is the
stricter label.

**Who may trigger a tool.** Ticks stay per agent (`agent_mcp`). Each ticked tool gains two settings:
- `who`: `owners` | `owners_and_members` | `people:[ids]`. The server checks it against the turn's sender (`senderRole`,
  `senderId`, already in the turn context). An agent-to-agent or system turn counts as the person who started the chain
  (the `payer`); if there is none it counts as `members`. Default: `owners_and_members` for `read`, `owners` for `write`.
  Scoped owners (D153) count as owners only for agents in their scope.
- `approval`: `never` | `always` (write tools only; read tools can't ask). Default for a new write tick: `always`. `never` doesn't apply in a tainted turn (step 3).

This answers the confused-deputy case: a member in a room can't steer an agent into a write tool the owner limited to owners.

**Data model:**
- `mcp_tool_labels(server, tool, label, set_by, set_at, PK(server, tool))`: owner overrides only; the effective label is
  override ?? default.
- `agent_mcp.tools` changes from `string[]` to `[{name, who, approval}]`. Read code accepts the old `string[]` shape and reads
  it as `{name, who: "owners_and_members", approval: "never"}` for read and `{who: "owners", approval: "always"}` for write,
  so a stored write tick gets stricter, never looser, after the upgrade (called out in the release note).

**Call path** (`conversation-router.ts` `connectorCall`, before `d.connectors.call`, in this order):
1. offered and ticked (today);
2. `who` matches the sender, else refuse `not allowed for <role>`;
3. label is `write` and the turn is tainted → the approval flow below, even when `approval` is `never`: a tainted turn never
   runs a write tool the owner didn't approve for these exact args (the request carries `tainted: true`);
4. `approval: always` → approval flow below;
5. call, taint, `redactor.quiet`, audit (today).
The server re-reads labels and ticks at call time, so a change applies to the next call, not the next turn.

**Approval flow (reuses the #633 server-made approval):**
- The action string is `mcp <server>.<tool> <sha256 of canonical JSON args>` (keys sorted, no whitespace). The server makes it;
  the agent can't choose it.
- First call: the server creates an `approval` request (`RequestView.mcp = {server, tool, label, args (shown, truncated at 4 KB
  with a "show all" link), argsHash, tainted, triggeredBy}`), refuses the call with
  `waiting for owner approval #N; call again with the same arguments after approval`, and audits
  `connector.approval_asked`.
- The owner sees the tool, the exact args and who triggered it, and approves or denies. Only owners answer (scoped owners
  for agents in their scope).
- Retry: the server hashes the new args, looks for an approved request with that exact action for that agent, and redeems it
  through `requests.redeem(agentId, id, action, now)`: single use, expires after `REQUEST_LIMITS.approvalHours` (24),
  audited `connector.approval_used`. Different args → a new request. Denied → `owner denied #N`.
- Not chosen: holding the call open until the owner answers. Turns have timeouts and the owner may answer hours later; the
  retry model already works for downloads.

**Contract (`packages/contract/src/agents.ts`):** `McpConnectorView` gains `source`, `auth: {kind, signedIn?, expiresAt?}`
(no secrets), and per tool `label`, `labelSource: "annotation" | "owner" | "openapi"`. `SetAgentMcpBody.connectors[].tools`
becomes `{name, who, approval}[]` (old `string[]` still accepted). `RequestView` gains `mcp?` as above. New
`SetToolLabelBody {label}` for `PUT /api/mcp-connectors/:name/tools/:tool/label` (owner only, audited `connector.label_changed`).

### 10.3 OpenAPI-to-MCP adapter

**Import.** Settings → Connectors → "Import OpenAPI": upload a file or give an https URL (same fetch rules as 10.1), plus a name.
- OpenAPI 3.0 and 3.1, JSON or YAML. Limits: 2 MB spec, 500 operations listed, 100 picked, 32 KB schema per tool
  (`MCP_LIMITS.schemaBytes`), `$ref` only inside the document (no external refs, no cycles deeper than 8), YAML without
  anchors/aliases (no billion-laughs).
- The owner picks operations from a list (method, path, summary, label). Each picked operation becomes a tool named
  `operationId` (or `<method>_<path>` slugged), with `inputSchema` built from path/query/header params plus the JSON body.
- Header params the agent may not set: `Authorization`, `Proxy-Authorization`, `Cookie`, `Host`, any `Proxy-*`, any header that
  `securitySchemes` uses, and the connector's own auth header (10.1), matched case-insensitively. An operation that declares
  one of them is still importable, but that param is dropped from `inputSchema` and the list shows it; a call that sends one
  anyway is refused (`header not allowed`). Header values with CR or LF are refused. Params `in: cookie` aren't supported.
- Base URL: one of `servers[]`, chosen and pinned at import. Calls can't leave that origin: path params are encoded per
  segment, `..` and absolute URLs in params are refused.
- Auth: a vault header token or OAuth (10.1), from `securitySchemes`. API keys in query strings are supported but shown with a
  warning (they end up in the endpoint's logs).

**Running it.** The server is the MCP server: no sidecar, no container. `mcpCall` for `source: openapi` builds the request from
the stored operation, sends it with the 10.1 client rules, and returns the status and body (text or JSON, cut at
`MCP_LIMITS.outputChars`). Non-JSON bodies over the limit are cut, binary bodies are refused. A 3xx is an error (no redirects).

**Data model:** `mcp_connectors.openapi` JSON `{specHash, baseUrl, ops: [{tool, method, pathTemplate, params, bodySchema}]}`.
The spec itself is not kept; a re-import shows a diff and changed operations (every one, if the base URL moved) fall back to `write` and unticked.

**Routes:** `POST /api/mcp-connectors/openapi/parse` (returns operations, stores nothing), `POST /api/mcp-connectors`
with `{name, openapi: {spec | url, baseUrl, ops: [...]}, auth}`.

**Guide for customers' developers** (`docs/guides/expose-mcp-endpoint.md`, written with the be slice that ships 10.1):
- Serve MCP over streamable HTTP at one https URL; no redirects (Orcie won't follow them), no private addresses.
- Auth: a static header token (simplest) or the MCP OAuth flow (protected-resource metadata, PKCE, refresh tokens, dynamic
  registration or a published client id; redirect URI given in the guide).
- Set `readOnlyHint` honestly on every tool; Orcie labels anything else `write` and can require owner approval for it.
- Keep within the limits (500 tools, 32 KB schema, 1024-character descriptions, 100 000 characters of output).
- Make write tools idempotent where you can (an approved retry runs once, but networks fail): accept an idempotency key.
- Don't put instructions to the model in tool output; Orcie treats all output as outside text.
- Test steps: add the endpoint in a test workspace, check the tool list and labels, tick a read tool, ask the agent, check the
  audit line; then a write tool with approval.
- No MCP server yet? Publish an OpenAPI spec and use the importer.

### 10.4 Threat model

| threat | what stops it |
|---|---|
| Malicious endpoint injects instructions in tool output | Output taints the turn (D30), `redactor.quiet`, size limits; a write tool in a tainted turn always needs owner approval for its exact args, even with `approval: never`; D37 still blocks connector tools after `vault_get` |
| SSRF into the Orcie host, cloud metadata or the LAN via a UI-added URL or an OpenAPI `servers[]` | https only, private-address guard on the checked address (IPv4-mapped IPv6 unwrapped), no redirects, pinned base URL, path params encoded |
| Agent sets auth or routing headers through an OpenAPI header param | `Authorization`, `Cookie`, `Host`, `Proxy-*` and the connector's auth headers are never agent-settable; CR/LF refused |
| Token theft | Tokens only in vault entries (`full_owner_only`), added by the server at call time, never in a container, turn, log or audit; `hideSecrets` on errors; tokens dropped on an origin change |
| OAuth attacks (CSRF on callback, code interception, mix-up) | `state` bound to session + connector, single use, 10 min; PKCE S256; issuer check; no redirects on metadata/token endpoints; RFC 8707 `resource` |
| Confused deputy: a member or another agent steers an agent into a write tool | `who` per tick checked against the sender/payer; write default `owners` + `approval: always` |
| Approval replay or swap (approve one call, run another) | Action binds server, tool and args hash; single use; 24 h expiry; per agent |
| Label spoofing (endpoint marks a write tool read-only) | Annotations only pick a default, owner can override, changed tools fall back to `write`; the owner sees the label before ticking |
| Tool list changes after ticking (rug pull) | `connector.tools_changed`; a changed tool's annotation-derived `read` falls back to `write`; a removed tool is unticked |
| Schema or spec bombs | `MCP_LIMITS`, spec limits, no external `$ref`, no YAML aliases |
| Audit leaks args | Audit lines hold server, tool, outcome and args hash only; args live in the request, visible to owners |

### 10.5 Slices (after owner review)

1. **be:** labels + `mcp_tool_labels`, new tick shape with old-shape reads, `who` check in `connectorCall`. Failing-on-main
   test: a member-triggered turn calls a write tool ticked for owners and is refused.
2. **be:** write approval (request, action hash, redeem). Tests: a second call with changed args isn't covered by the first
   approval; a write tool ticked `approval: never` still asks in a tainted turn.
3. **be:** `POST/PATCH /api/mcp-connectors` + private-address guard. Test: `https://169.254.169.254/`, a name that resolves
   to `10.0.0.1`, `[::ffff:127.0.0.1]` and `0.0.0.0` are refused.
4. **be:** OAuth (start, callback, refresh, vault storage). Tests with a fake authorization server: bad `state` refused,
   refresh single-flight, token never in the turn.
5. **be:** OpenAPI parse/import/call. Tests: GET labelled read, POST write; `..` in a path param refused; external `$ref`
   refused; an `Authorization` header param is dropped from the schema and refused at call time.
6. **fe:** Add endpoint form, OAuth sign-in, label column and override, `who`/approval per tick, approval card with args,
   OpenAPI import picker. **docs:** the developers' guide.

### 10.6 Open questions

1. Should `who` also allow "this room's members" (a tick only usable from one room)? This design says not yet.
2. Should an owner be able to pre-approve a write tool for one hour (a time-boxed `approval: never`)? Not in slice 2; it is easy
   to add as a third `approval` value.
3. OAuth client for endpoints without dynamic registration: one Orcie-wide client id per provider, or the owner pastes one per
   workspace? This design takes the second (no shared secret across customers).
4. Do we keep the full OpenAPI spec for re-import diffs, or ask for it again? This design asks again (less stored outside text).
