# D138: DeepSeek as an API-key provider

Author: automapal-orcie-backend-3. Status: design for review (owner priority 2026-12-17: a demo for users in China; api.anthropic.com is blocked there).

## What
The owner adds their own DeepSeek key. Agents on provider `deepseek` run Claude Code in the Claude image against DeepSeek's Anthropic-compatible API (`https://api.deepseek.com/anthropic`), through the model tunnel (D46), exactly as OpenRouter does (D112). The key lives on the server like other provider credentials and never enters a container.

## Shape (copy of D112, so frontend and tests can mirror it)
- **Contract** `packages/contract/src/providers.ts`: `deepseek: { name: "DeepSeek", models: ["deepseek-flash", "deepseek-v4-pro"], retired: ["deepseek-chat", "deepseek-reasoner"] }` (corrected 2026-12-17 against DeepSeek's Anthropic-API page: only these two names are accepted, any other non-Claude name is a 400; the first release's names are retired and agents on them move to the default). No `accountList`: the two ids are the list; `deepseek-flash` is the default (first). Provider id `deepseek`; the web reads `PROVIDERS`, so the picker (setup and Settings → AI providers) needs no new API.
- **Rules** `model-proxy.ts`: `DEEPSEEK_API = "https://api.deepseek.com/anthropic"`, `DEEPSEEK_KEY = /^sk-[A-Za-z0-9]{20,100}$/`, `deepseekRules(base)` = openrouterRules with these: only `POST /v1/messages`, DeepSeek's host, the owner's key as bearer, the model lock to the hired id, `provider: "anthropic"` segment (the CLI's own). A bad key shape is refused before any call ("the DeepSeek key is not usable; sign in again").
- **Provider** `adapters/deepseek-provider.ts`: `createDeepSeekProvider` + `deepseekProviderKeys` + `cleanDeepSeekKey`, same as `openrouter-provider.ts` minus the models reader. Registered in `main.ts` with `providerKeys["deepseek"]`.
- **Containers** `agent-containers.ts`: `deepseek` uses the Claude image and `canRun` (as openrouter).
- **Same rules as OpenRouter:** the turn is `limited` (no vault tools, no browser outside relaxed mode, D102); `RELAXED_BROWSER_PROVIDERS` gains `deepseek`; D100 switch to and from DeepSeek carries memory over.
- **CLI:** `orcie provider signin deepseek` (hidden prompt, never on the command line), `provider remove deepseek`; usage/help text and "Known providers" updated.
- **Usage pricing** `usage.ts`: `USAGE_API_KEY_PROVIDERS` gains `deepseek`; `USAGE_PRICES.deepseek` has rows for both models, taken from DeepSeek's public price page on the date in `USAGE_PRICES_DATE` (I will read it when I build; a model with no row shows no cost). The web only shows what the server sends; the note in `UsageSection` names "OpenRouter's prices", so it becomes "the provider's published prices".

## Known differences to handle
- DeepSeek's Anthropic endpoint does not support every Claude feature (image and document blocks, some beta headers). `bodyRefusal` already refuses beta headers outside the allow list; for DeepSeek an image block is refused with a plain "DeepSeek can't read images" reply before the call, not a mid-turn failure.
- Per DeepSeek's page: `deepseek-flash` takes images, `deepseek-v4-pro` replaces them with "[Unsupported Image]"; a client tool with `type: "custom"` is a 422; `tool_choice` any/tool is a 400 in thinking mode; `is_error` on a tool result is ignored. Untested without a key.
- The wire call is not tested against the real service until the owner gives a key (a real call goes through the commander and the owner, as D112). Until then the tests use a mock upstream.

## Tests
Sign-in refused without a valid-shaped key; the key never appears in a container's env, files or the DB in clear; a turn goes through the tunnel to a mock endpoint with the bearer and the right path and host; any other path or method refused; model lock; vault tools and browser refused for a DeepSeek agent outside relaxed mode (the tools offered, not only the refusal); Claude → DeepSeek → Claude; usage shows a cost for both models and "included" for none; CLI sign-in, remove and unknown-name text. Mutation checks: dropping the key-shape check, the host, the path rule or the `limited` flag each fails a test.

## Gates and owners
Touches the model proxy's rules, so it needs the Mac hook run before release (as D123). **Owners:** backend-3 (contract, rules, provider, CLI, pricing), frontend-2 (provider in setup and the picker, usage note, 1280/390), commander (hook run, UI check, the real call with the owner's key), QA review.
