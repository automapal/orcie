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
