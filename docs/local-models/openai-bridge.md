# Owner recipe: an OpenAI-only server behind a LiteLLM bridge (#562)

> **You no longer need a bridge.** Orcie now registers an OpenAI-only server (NIM on a DGX Spark, a plain vLLM) directly.
> In Settings → AI providers, add a Local model with the server's own address (for example `http://<spark-host>:8000`,
> with no `/v1`) and its key, if it has one. The check finds that only `/v1/chat/completions` answers and stores the endpoint
> as an OpenAI one. It runs the tool round trip over chat completions. Orcie then translates each of the agent's calls,
> including streaming and tool calls, so the key still stays on the server. The recipe below still works if you would
> rather run LiteLLM yourself. [automapal-orcie-be-4]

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
  master_key: <bridge-key>                     # what Orcie sends to the bridge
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

The upstream key lives only in `litellm.yaml`. Orcie holds only the bridge key (`master_key`), on the server. It sends
the key as `Authorization: Bearer <bridge-key>` and never puts it in an agent container. The upstream key never reaches
Orcie at all.

## 4. Register in Orcie (#558 Local model)

In Settings → AI providers, add a Local model. Give it a label, the URL `http://<bridge-host>:4000` (no `/v1`), and the
bridge key. Plain `http` is accepted only for a private, loopback or `.local` address. Anything else needs `https`.
Orcie checks the endpoint when you add it and stores it only if the check passes:

1. `GET /v1/models`: LiteLLM lists the `model_name`s from your config (`my-model`). These become the models you can hire.
2. A 1-token `POST /v1/messages` to the first one. It must answer in the Anthropic Messages shape.
3. One tool-call round trip per model. A model that fails it is still listed, but marked.

Then hire an agent on `my-model`. Its Claude Code runs with `--model my-model`, and its family names (opus, sonnet,
haiku and the small model) all mean `my-model` too, so every call asks for that name. Orcie passes only
`POST /v1/messages` with exactly the hired model to the bridge, so LiteLLM receives `my-model`, a `model_name` it
routes. Tokens are counted at a price of 0. If the bridge is down, the turn fails with "Local model <label> can't be
reached", and nothing is sent to another provider.

Probe it from the Orcie host before you add it. These are the calls the check makes:

```sh
curl -s http://<bridge-host>:4000/v1/models -H 'authorization: Bearer <bridge-key>'
curl -s http://<bridge-host>:4000/v1/messages -H 'authorization: Bearer <bridge-key>' -H 'anthropic-version: 2023-06-01' \
  -H 'content-type: application/json' -d '{"model":"my-model","max_tokens":16,"messages":[{"role":"user","content":"hi"}]}'
```

## Troubleshooting

- **Registering the server directly is refused with "that server only speaks the OpenAI API"** (`local_openai_only`).
  Only an Orcie server from before #562 says this. A current one registers the server directly (see the note at the top).

- **Upstream logs `POST /v1/responses` 404, then later calls fail with "no deployments available".** The model is
  written `openai/<name>`. LiteLLM sent the turn to `/v1/responses`, the chat-only server answered 404, and LiteLLM put
  the deployment into cooldown, so every call after that fails. Change it to `openai/chat_completions/<name>` (or set
  `use_chat_completions_api: true`) and restart LiteLLM to clear the cooldown.
- **LiteLLM hangs or errors at startup with no network.** `LITELLM_LOCAL_MODEL_COST_MAP=True` is missing.
- **401 from the upstream.** `api_key` in `litellm.yaml` is wrong. A 401 from the bridge means the key registered in
  Orcie is not `master_key`.
- **Adding the bridge is refused as not the Anthropic API** (`local_not_anthropic_api`). Either `/v1/models` listed no
  model, or `/v1/messages` did not answer in the Anthropic shape. Run the two `curl` calls above to see which.
- **Adding it is refused as a bad address** (`local_bad_url`). One of these is the cause:
  - The URL is plain `http` to a public address. Use `https`, or put the bridge on a private, loopback or `.local`
    address.
  - The address is link-local or a cloud metadata address (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`). These are
    never allowed, not even over `https`. Bind the bridge to another address.
  - The URL is malformed: it is not `http` or `https`, or it carries a user name, password, query string or `#` part.

[automapal-orcie-be-2]
