# Local models: tested servers (#558)

What the Local model provider (#558) and the OpenAI-only bridge (#562) were really run against, and how.
"Stub" means a small fake server written for the test, not a real model server. When a run is done, add a row
for it here. Each row needs the server and its version, the model, the Claude Code version, how it was run and what happened.

[automapal-orcie-be-4]

## Status

**No real model server has passed yet.** The real vLLM and Ollama walk with egress blocked (#558 slice 3) has not been run.
It needs a host that can serve a small model. Until it's done, treat this table as the full record and #558 as open.

## Real runs

| Server | Model | Claude Code | How | Result |
|---|---|---|---|---|
| Ollama 0.40.16, `OLLAMA_CONTEXT_LENGTH=32768` | `qwen2.5:7b` | 2.1.354 | `tools/spike-local-llm.mjs` on a Mac, at 76e4d980 | **FAIL.** Claude Code refused the raw model name (`unrecognized_model`) before sending anything, so 0 `/v1/messages` calls were made. The script also detected Ollama by its port, so `--pull` never ran. Both are fixed in the script (see below), but it hasn't been rerun yet. |
| LiteLLM 1.114.2 → chat-only stub | stub model | real Claude Code turn | #562 spike (`spikes/562/FINDINGS.md` on branch `be/562-spike`) | **PASS.** tool_use / tool_result round trip, streaming and one real Claude Code turn all worked, and nothing went to any other host. The model has to be `openai/chat_completions/<name>`. Plain `openai/<name>` calls `/v1/responses`, and a chat-only server answers that with 404. |
| vLLM | — | — | not run | — |
| Ollama, walk with egress blocked | — | — | not run | — |

## Repeatable checks in the repo

| Check | What it runs against | How to run |
|---|---|---|
| `packages/server/test/local/local-bridge.docker.test.ts` | A real agent container with its egress blocked, a real LiteLLM image, and a chat-only node stub serving `qwen`. It checks a Bash round trip (`echo orcie-562-ok`), that no key enters the container, and that stopping LiteLLM fails the turn as `local_unreachable`. | Opt-in. Set `ORCIE_LOCAL_DOCKER=1`, `ORCIE_LOCAL_AGENT_IMAGE=<image built from packages/agent/Dockerfile>` and `ORCIE_LITELLM_IMAGE=ghcr.io/berriai/litellm:main-v1.114.2`, then run vitest on that file. It's skipped unless all three are set. |
| `local-probe`, `local-turn`, `local-accounts`, `local-address`, `local-bridge`, `local-routes-refuse` (same folder) | In-process stub upstreams and a fake container. | Run with the normal server suite. |
| `packages/e2e/tests/p558-local-providers-ui.spec.ts`, `p562-local-refusals-ui.spec.ts` | Web flows against stubs. | Run with the e2e suite. |

The in-process checks cover these behaviours:

- **Probe:** `GET /v1/models`, then a 1-token `/v1/messages`, then one tool round trip per model.
- **Refusals:** `local_unreachable`, `local_not_anthropic_api`, `local_bad_url` and `local_openai_only`.
- **Address rules and DNS-rebinding pinning.**
- **Proxy rules:** only `POST /v1/messages`, for the hired model only.
- **Keys:** the owner's key is used as the bearer, and the client's credentials never reach the endpoint.
- **No fallback:** when the endpoint is unreachable or removed, the turn fails and no other host is tried.
- **Usage:** priced at 0.

None of these talk to a real model.

## How to run the spike against a real server

```sh
# Ollama (detected by /api/version on any port; --pull fetches the model first)
node tools/spike-local-llm.mjs --base http://127.0.0.1:11434 --model qwen2.5:7b --ctx 32768 --pull
# vLLM or any server that answers /v1/messages
node tools/spike-local-llm.mjs --base http://<host>:8000 --model <served-model-name>
```

The script starts Claude Code with the alias `claude-sonnet-4-5`. A capture proxy rewrites `body.model` to `--model` and
checks each request against the proxy's `BODY_KEYS`, `BLOCK_TYPES` and `CLIENT_BETAS`. It prints `VERDICT: PASS` only if
Claude Code ran Bash and the echo came back. Record the server version, model, context length, Claude Code version and
verdict in the table above.

For a server that offers only `/v1/chat/completions`, put LiteLLM in front of it first. See [openai-bridge.md](openai-bridge.md).
