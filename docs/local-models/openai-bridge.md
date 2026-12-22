# Owner recipe: an OpenAI-only server behind a LiteLLM bridge (#562)

For a model server that offers only `/v1/chat/completions` (NIM, vLLM and similar). Claude Code speaks the Anthropic
Messages API, so you run LiteLLM yourself, next to the server, to translate `/v1/messages` into chat completions.
Orcie does not run or ship it. The Codex runner is not used for local models: Codex 0.174 needs `/v1/responses`
and rejects `wire_api = "chat"`.

Checked with LiteLLM 1.114.2 and Claude Code against a chat-only stub: tool_use / tool_result round trip and
streaming both work (`spikes/562/FINDINGS.md` on branch `be/562-spike`).

## 1. Install (venv)

```sh
python3 -m venv ~/litellm-venv
~/litellm-venv/bin/pip install 'litellm[proxy]==1.114.2'
```

## 2. Config (`litellm.yaml`)

```yaml
model_list:
  - model_name: my-model                       # the alias Claude Code asks for
    litellm_params:
      model: openai/chat_completions/<name>    # <name> = the model id your server knows
      api_base: http://<server-host>:<port>/v1
      api_key: <upstream-key>                  # stays here, see below
general_settings:
  master_key: <bridge-key>                     # what Orcie / Claude Code sends to the bridge
litellm_settings:
  telemetry: false
```

The `chat_completions/` part of the model name is required. With plain `openai/<name>` LiteLLM sends the turn to the
upstream `/v1/responses`.

## 3. Run

```sh
LITELLM_LOCAL_MODEL_COST_MAP=True LITELLM_TELEMETRY=False \
  ~/litellm-venv/bin/litellm --config litellm.yaml --host 127.0.0.1 --port 4000
```

- `LITELLM_LOCAL_MODEL_COST_MAP=True` stops LiteLLM fetching its price map from GitHub at startup.
- `LITELLM_TELEMETRY=False` turns off its telemetry. With both set, a run under an outbound trap made no external calls.
- Bind to an address the Orcie host can reach and nothing else can.

## Keys

The upstream key lives only in `litellm.yaml`. Claude Code and Orcie only ever hold the bridge key (`master_key`), so
the upstream key never reaches an agent container or Orcie's own config.

## 4. Register in Orcie (#558 Local model)

Add the bridge as a Local model: URL `http://<bridge-host>:4000`, key = the bridge key, and model = the `model_name`
from the config (`my-model`). Orcie runs Claude Code with an alias it accepts (`--model sonnet`), because Claude Code
refuses an unknown name such as `qwen2.5:7b` with `unrecognized_model` before it sends anything. The #558 proxy rewrites
`body.model` to the model you registered, so LiteLLM receives `my-model`, a `model_name` it routes.

Probe it from the Orcie host before relying on it:

```sh
curl -s http://<bridge-host>:4000/v1/messages -H 'x-api-key: <bridge-key>' -H 'anthropic-version: 2023-06-01' \
  -H 'content-type: application/json' -d '{"model":"my-model","max_tokens":16,"messages":[{"role":"user","content":"hi"}]}'
```

## Troubleshooting

- **Registering the server directly is refused with "that server only speaks the OpenAI API"** (`local_openai_only`).
  Orcie's probe found that `/v1/messages` fails and `/v1/chat/completions` answers, as NIM does. Do steps 1 to 3 and
  register the bridge's address instead. Orcie has no translator of its own.

- **Upstream logs `POST /v1/responses` 404, then later calls fail with "no deployments available".** The model is
  written `openai/<name>`. LiteLLM sent the turn to `/v1/responses`, the chat-only server answered 404, and LiteLLM put
  the deployment into cooldown, so every call after that fails. Change it to `openai/chat_completions/<name>` (or set
  `use_chat_completions_api: true`) and restart LiteLLM to clear the cooldown.
- **LiteLLM hangs or errors at startup with no network.** `LITELLM_LOCAL_MODEL_COST_MAP=True` is missing.
- **401 from the upstream.** `api_key` in `litellm.yaml` is wrong. A 401 from the bridge means the key Orcie sends is not `master_key`.

[automapal-orcie-be-2]
