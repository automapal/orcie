# Codex offline harness (P1 entry tests)

`responses-mock.ts` is a local mock of the OpenAI Responses API. Point the Codex CLI at it and script the model's tool calls,
so P1's entry tests (the hook-equivalence gate in ARCHITECTURE.md row P) run with no account and no spend:

```
codex exec --json --skip-git-repo-check --ephemeral --ignore-user-config \
  -c model_provider='"mock"' \
  -c 'model_providers.mock={name="mock",base_url="<mock.url>",wire_api="responses",env_key="MOCK_KEY"}' \
  -m gpt-5.5 "go" </dev/null      # with CODEX_HOME=<a temp dir> and MOCK_KEY=<anything>
```

Use a slug from Codex's built-in catalog (`-m gpt-5.5`), not an unknown name: the tool surface depends on the model's
metadata. `codex-mock.test.ts` runs the CLI only when `CODEX_BIN` points at it (`npm i @openai/codex` in a temp dir, then
`CODEX_BIN=<dir>/node_modules/.bin/codex`).

Findings from the spike with Codex CLI 0.174 (commander, 2026-12-04):

- **Deny works:** a PreToolUse command hook with `permissionDecision: "deny"` (or exit 2) blocks `exec_command`, even with
  `-s danger-full-access` and `approval_policy=never`. The hook's input matches Claude Code's: `tool_name: "Bash"`,
  `tool_input.command`.
- **Fail open:** exit 1, garbage output, or a hang past the hook's `timeout` lets the command run.
- **Trust:** hooks only run once trusted, or with `--dangerously-bypass-hook-trust`.
- **`write_stdin` bypasses the hook:** an allowed `exec_command("bash")`, then `write_stdin("touch …")`, ran the command
  with no hook call. `--disable unified_exec` did not remove `write_stdin` for `gpt-5.5`.
- **Tool surface depends on the model:** `gpt-6.2-sol` was offered no `tools` array at all (likely code mode).
- **Disabling tools:** `-c web_search="disabled"` and `--disable` for multi_agent, view_image, apps, plugins, browser_use,
  computer_use, in_app_browser, image_generation and goals leave `exec_command`, `write_stdin` and `request_user_input`
  with the fallback metadata.
- **Telemetry:** analytics are on by default; `-c analytics.enabled=false` turns them off.
