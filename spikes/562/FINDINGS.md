# #562 spike: Codex runner against an OpenAI-only server (stubs only, no Docker)
Codex CLI 0.174.0 (our pin), production `codexArgs` for gpt-6-luna, only the `model_providers.orcie` entry swapped to a local stub.
Stub: `openai-stub.mjs [port] [--no-responses] [--no-chat] [--require-key=KEY]`. Harness: `prod.sh <label> <wire_api> [stub flags]`
(env: KEYENV=1 adds env_key, FRONT=1 key-injecting proxy, NOKEYENV=VAR=1 drops ORCIE_MODEL_KEY). Outbound trap = HTTP(S)_PROXY to a logging listener, `env -i`.

| Run | Command | Result |
|---|---|---|
| wire_api="chat" | `KEYENV=1 ./prod.sh chat chat --no-responses` | codex refuses to start: `wire_api = "chat" is no longer supported` (config error, no request made) |
| responses, chat-only server | `KEYENV=1 ./prod.sh chatonly responses --no-responses` | POST /v1/responses 404, codex retries ~6x, exit 1 |
| responses, full stub | `KEYENV=1 ./prod.sh tool responses` | turn completes; one tool round trip works (see below) |
| key injected by proxy | `NOKEYENV=ORCIE_UNUSED=1 FRONT=1 ./prod.sh inject responses --require-key=sk-injected-999` | exit 0, stub saw the injected key on both requests; no key in the container env |
| no key anywhere | `NOKEYENV=ORCIE_UNUSED=1 ./prod.sh nokey responses --require-key=sk-injected-999` | no Authorization header sent, 401s, exit 1 |

## Answers
1. **Wire API: `/v1/responses` is required.** 0.174 removed `wire_api="chat"`; a server offering only chat-completions (e.g. NIM) cannot drive Codex without a Responses->chat translation layer in front of it.
2. **Tool round trip works** on responses. Code-mode models get no top-level `tools`; `input[]` carries an `additional_tools` item with one `custom` tool `exec` (JS isolate; nested tools: apply_patch, mcp__orcie__*, ...). Stub answers `custom_tool_call` name=exec; the next request carries `custom_tool_call_output` with the script result. A server must pass `custom` tools and `custom_tool_call` items through unchanged.
3. **Key can stay out of the container.** With no env_key and no ORCIE_MODEL_KEY, codex sends no Authorization header, so a proxy in front can inject it (works as in #558). The tunnel key is not needed for the upstream call itself.
4. **No outbound attempts** with production flags (trap log never created across all runs). With non-production flags (no `--ignore-user-config`-style args) codex tried github.com, api.github.com, chatgpt.com. Limits: proxy trap only (`unshare -rn` not permitted here), so a client ignoring proxy env would not be seen.

[automapal-orcie-be-2]

---
# Bridge check: LiteLLM `/v1/messages` in front of a chat-only stub
LiteLLM 1.114.2 (`pip install 'litellm[proxy]'` in a venv, works here), stub `node openai-stub.mjs 0 --no-responses --require-key=sk-upstream-1`
(stub fixed: raw `data: [DONE]`, non-stream JSON replies). Config `litellm-cfg.yaml`, requests `bridge-curl.sh`. Claude Code run:
`echo "run a command" | env -i ... ANTHROPIC_BASE_URL=http://127.0.0.1:4111 ANTHROPIC_API_KEY=sk-bridge-local HTTP(S)_PROXY=<trap> claude -p --model bridge-model --output-format stream-json --verbose --dangerously-skip-permissions`

1. **Gotcha:** with `model: openai/<name>` LiteLLM 1.114 sends `/v1/messages` turns to the upstream **`/v1/responses`** (404 on a chat-only server, then the deployment goes into cooldown, so later calls fail with 429-style "no deployments"). Use `model: openai/chat_completions/<name>` (or `use_chat_completions_api: true`) to force `/v1/chat/completions`.
2. **Tool round trip survives:** `tool_use` (id, name, input JSON) maps to chat `tool_calls`; `tool_result` maps to `{"role":"tool","tool_call_id":"call_1","content":"hi-result"}` upstream; stop_reason `tool_use` / `end_turn` correct. Checked via curl (non-stream and stream) and through real Claude Code (assistant tool_use -> user tool_result -> assistant "done", result success; tool input arrived intact).
3. **Streaming works:** Anthropic SSE events (`message_start`, `content_block_start` tool_use, `input_json_delta` chunks, `content_block_stop`, `message_delta`, `message_stop`) all well-formed.
4. **Key:** Claude only has the bridge key (`sk-bridge-local`); the upstream key lives in LiteLLM config and the stub saw `keyOk:true`. Claude prints `unrecognized_model` for `bridge-model` (warning only, turn completes).
5. **Outbound:** LiteLLM (with `LITELLM_LOCAL_MODEL_COST_MAP=True`, `LITELLM_TELEMETRY=False`) and Claude Code (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`) both ran under the proxy trap: trap log empty. Without the cost-map flag LiteLLM fetches it from GitHub at startup. Proxy-trap only, as before.

[automapal-orcie-be-2]
