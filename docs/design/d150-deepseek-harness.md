# D150: DeepSeek Harness is the runtime for DeepSeek agents

Author: orcie-dsh-lead. Status: design; owner direction 2026-12-18 in session ("I want to integrate deepseek
harness with orcie when deepseek model are used for the agents … the memory still needs to be transferrable …
efficient just like you, but still providing the core features from orcie").

## What

When an agent's provider is `deepseek`, its container runs **DeepSeek Harness** (`dsh`, pinned
`@deepseek-ai/dsh@0.3.0-rc.4`) instead of Claude Code. Provider id, models (`deepseek-flash`, `deepseek-v4-pro`),
sign-in (the owner's DeepSeek key), usage pricing, memory, rooms, reminders, tasks, budgets and the provider switch
are unchanged. Every other provider keeps the runner it has today (Claude Code; Codex and Gemini outside this row).

Claude Code is a good harness for Claude models, but its system prompt and tool protocol are Claude's. DeepSeek
Harness is the harness DeepSeek built for its own models: its prompt, tool schemas and context management are the
ones the model is tuned for. On a DeepSeek model that is the difference between an agent that uses its tools
properly and one that does not.

## Shape

- **Container runtime.** The agent image gains `@deepseek-ai/dsh@0.3.0-rc.4` and its client, pinned through
  `packages/agent/image/dsh/package.json` + lock (as Claude Code is), installed at `/opt/dsh`. The agent service
  gains a second runner, `packages/agent/src/dsh.ts`. The server names the runtime on the turn (`runtime: "dsh"`
  in `POST /turn`); only provider `deepseek` sets it. `/capabilities?runtime=` and the restricted-turn gate use
  the selected runner (the server asks about `dsh`).
- **Per turn.** Like the Claude CLI, one dsh process serves one turn: `dsh --profile sdk-minimal` with a per-turn
  patch file and `DSH_HOME` under the agent's own disk (`/data/.dsh`). It speaks the SDK stdio JSON-RPC protocol:
  `initialize` → (`session/resume` | fresh id) → `session/prompt` → `session.event` / `session.status` →
  `shutdown`. Per turn because the model key is per turn. What it is told (cwd `/data`, provider
  `deepseek-official`, model = the hired one) is the same the Claude runner is told.
- **Model access is unchanged where it matters.** `DEEPSEEK_BASE_URL = <turn tunnel>/anthropic` and
  `DEEPSEEK_API_KEY = <turn model key>`; no provider key ever enters the container. DSH's Messages request fits
  `deepseekRules` with two adjustments:
  1. `initialize.maxTokens` is set at Orcie's `MAX_OUTPUT_TOKENS` ceiling (128 000; DSH's own default is 256 000,
     which the proxy refuses), and
  2. the `dsh_plugin_packages` request extension is disabled (its row is turned off in the patch).
  The rest of the body (`thinking`, `output_config`, in-history system updates, `tools` with `input_schema`) is
  already in `BODY_KEYS` / `BLOCK_TYPES`. Images go inline: DSH falls back to inline base64 when its Files API
  call is refused by the tunnel, so no new tunnel route is opened.
- **Tools and policy — the same core.**
  - The existing Orcie MCP server is attached through `@deepseek-ai/dsh-mcp-client` (serverName `orcie`) with the
    turn's tool URL and token: names stay `mcp__orcie__<name>`, and every call is handled by the same agent-tools
    handler the Claude runner uses.
  - The roster is the turn's allowed set: the built-ins `bash`, `read`, `write`, `edit`, `apply_patch`, `glob`,
    `grep`, `read_image` (what Claude's Read/Write/Edit/Glob/Grep/Bash do), the allowed Orcie tools (the limited
    turn still offers no vault tools and no browser outside relaxed mode), and web/browser only under the same
    flags. The per-turn patch enables only what the roster allows; the MCP server also filters its offered list.
  - Every tool call goes to the same server `/decide` gate through DSH's Claude-Code hooks bridge
    (`@deepseek-ai/dsh-hooks-claude-code`) running the existing `pretool-hook.js` and `posttool-hook.js` with the
    same per-turn hook token: taint, the vault hold and the guest refusal stay one implementation.
  - A restricted turn mounts no tools at all (no file tools, no MCP): the patch is built from nothing, as the
    Claude runner's `--tools ""` and empty MCP config are.
- **Sessions and memory — transferable.**
  - Orcie's memory (notes, recall, rooms, promises, reminders, tasks, files, the profile, the per-turn memory and
    history blocks) stays server-side and provider-neutral. DSH's `remember` is Orcie's `remember` over MCP: there
    is no second memory store.
  - The session ref is a valid Orcie session id (`session-<hex>`), chosen by the runner for a new session. An
    existing ref is restored with `session/resume`; if restore rejects (missing, unreadable, incompatible,
    occupied) the runner starts a fresh id and says so with a `session` turn line, so the server's ref updates.
  - DSH keeps its session log (and its compaction summaries) under `DSH_HOME` on the agent's own disk. That disk
    survives Restart, upgrade, export/import and the D100 provider switch. The server's per-provider session row
    means deepseek → claude → deepseek resumes the DSH session when it still restores; if not, a new session gets
    the memory block and the D87 history block exactly as today.
- **Profile/system prompt.** The per-turn `system` text (profile frame + platform rules) is given to DSH as its
  `system-prompt` persona through `DSH_SYSTEM_PROMPT` (the per-turn process reads the env at boot).
- **Usage.** `assistant/message.usage` becomes the same `usage` turn line (`inputTokens`, `outputTokens`).
- **Turn lines.** `assistant/message` text blocks → `text`; `tool/call` → `tool` (name, detail, id);
  `tool/result` → `tool_end` (ok/isError); usage → `usage`; a failed `turn/end` → `error`; the session line as
  above. Event shapes are read defensively (the same way `parseClaudeLine` reads the CLI's stream).
- **Stop.** DSH has no cancel request: the runner kills the turn's process (SIGTERM, then SIGKILL after a short
  grace), exactly the `claude` runner's stop path. The turn's tunnel key dies with the turn.

## Out of scope (follow-ups)

- Web tools (`web_search`, `web_fetch`) for DSH: the web setting does not add DSH's own web tools in this slice.
- Host agents (Claude Code only), other providers, in-DSH subagents/skills/plugin manager (not mounted).
- A real paid-model call: as D138, a real call needs the owner's key; tests use a mock Messages upstream.

The browser on a relaxed-mode DeepSeek turn is the existing sidecar MCP server (`mcp__browser__*`, the same
stdio pipe Claude starts; the sidecar lists only `BROWSER_TOOLS`), and the vault tools come through the same
Orcie MCP server. A limited turn has neither.

## Tests

- Unit: event → turn-line mapping (text, tool, tool_end, usage, error, session); roster per flag (limited, web,
  browser, relaxed, restricted); the per-turn patch's rows; resume fallback; the model request fields the tunnel
  checks.
- Integration (no Docker): spawn the pinned `dsh` `sdk-minimal` profile against a mock Messages upstream and a
  source checkout, drive one real prompt turn through the runner, assert text/tool/usage/session lines; drive a
  two-turn resume and a refused-resume fallback; call one Orcie MCP tool end to end.
- `npm run typecheck`; the unit tests of the packages touched (`agent`, `server`).
- Image: `packages/agent/Dockerfile` builds with the pinned dsh lock (the image check).

## Gates

- `packages/agent` changes need the Mac hook run before release (rule 5). The image version is pinned like
  Claude Code's; a bump is a reviewed change.
