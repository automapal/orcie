// The AI providers an agent can run on, and their models (plan row P, P0: owner's rule, 2026-12-04).
//
// Hiring picks a provider, then one of its models. After the hire the model can change to another of the same provider's, and
// the owner can switch the provider (D100) with PUT /api/agents/:id/resources {providerId, model}, on their own: running turns
// finish first and new ones wait, the container restarts on the new provider's image with the same disk, and memory, notes,
// promises, reminders, tasks, vault grants, rooms and history carry over. Checked at once, then 202 {agent} with
// `providerSwitch` ({providerId, model, startedAt, stage: "waiting" | "restarting"}, on AgentView until it ends; an agent event at each
// stage and at the end). Done: audited agent.provider_changed ("<from> <model> -> <to> <model>"), one line in the agent's DM.
// If the container won't start on the new image, the agent stays on its provider, nothing is audited and its DM says so.
// 409 provider_switch_running while a switch or lay-off of the agent runs. Each provider keeps its own session per conversation:
// switching back resumes it, with the messages it missed as history.
//
// GET /api/models (owner only) -> ModelsView: every shipped provider, signed in or not, with its built-in models; a signed-in
// provider's list is narrowed to the models its account offers, when that is known (D68).
//
// Refusals (400, `code`):
//   model_not_for_provider  POST /api/agents, HR's hire_agent or PUT /api/agents/:id/resources with a model that is not one of
//                           the provider's (the agent's own provider for a model change, the new one for a switch).
//   provider_via_resources  PATCH /api/agents/:id naming `providerId` (D100: the switch is PUT /resources). Never silently ignored.
//   provider_not_signed_in  a hire (POST /api/agents or HR's hire_agent), or a switch, to a provider that isn't signed in.
// A switch that isn't exactly {providerId, model}, or names a provider nobody ships, gets 400 bad_resources; naming the agent's
// own provider is no change (the rest of the body applies as usual).
// HR's hire_agent gets the same refusals as tool errors, with the code at the start of the message.
//
// Existing agents: a model the owner chose and the provider accepted stays valid. The agent moves to its provider's default
// model (one `agent.model_reset` audit row and a note in its direct message) only
//   (a) at start-up, when its stored model is in another provider's built-in list, or
//   (b) when a turn fails because the provider itself reports the model doesn't exist (P0b).
// A fetched list, or a failed fetch, never resets anything. An agent whose provider is signed out keeps its record; its turns
// are refused until the owner signs in again.

export interface ProviderInfo {
  /** Shown in the hire wizard and on the agent. */
  readonly name: string;
  /** Built into this release; the first is the default. */
  readonly models: readonly string[];
  /** Models this provider used to offer and now refuses; agents still on one move to the default at start-up. */
  readonly retired?: readonly string[];
  /** The account's own list is the list (OpenRouter: hundreds of models), not a narrowing of `models`; `models` are then the default and the fallback when the list can't be read. */
  readonly accountList?: boolean;
  /**
   * D123: when set, only these can be hired or switched to; a listed model outside it is "not supported yet" (OpenAI: the request
   * shapes the model proxy's rules know, measured from the pinned Codex CLI). Unset: every listed model can be used.
   */
  readonly supported?: readonly string[];
}

/**
 * The providers this release ships, by id. P2 adds grok. OpenAI (P1) runs the Codex CLI and lists only models that passed the
 * entry tests (gpt-5.5); a server offers it only once setup has built the Codex image and the owner has signed in with ChatGPT (D49).
 */
export const PROVIDERS: Readonly<Record<string, ProviderInfo>> = {
  claude: { name: "Claude", models: ["sonnet", "opus", "haiku"] },
  // gpt-5.5 is refused for Codex on a ChatGPT login; the ChatGPT /codex/models list for the owner offers gpt-6-luna and
  // gpt-5.6-luna (not gpt-6-sol, the CLI default). The server narrows this list to what the signed-in account offers (D68).
  // D123 (owner, 2026-12-15): the picker lists every model the ChatGPT account offers (accountList), as for OpenRouter; only the
  // ones in `supported` can be hired or switched to, the rest say "not supported yet" (their request shape isn't checked).
  // gpt-6.3-astra (#236): in the Codex 0.180.0 catalog (minimal_client_version 0.177.0), code-mode only like the luna models.
  openai: { name: "OpenAI", models: ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.3-astra"], retired: ["gpt-5.5", "gpt-6-sol"], accountList: true, supported: ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.3-astra"] },
  // D103: runs the Gemini CLI, signed in with the owner's Google account ("Login with Google"). Models the pinned CLI (0.73.0) knows;
  // narrowed to what the account offers when that is known.
  // D112: Claude Code against OpenRouter's Anthropic-compatible API, signed in with the owner's OpenRouter key. OpenRouter's own ids;
  // the picker narrows this to OpenRouter's model list when it can be read.
  openrouter: { name: "OpenRouter", models: ["anthropic/claude-sonnet-4.5", "openai/gpt-5", "google/gemini-2.5-pro", "deepseek/deepseek-chat-v3.1"], accountList: true },
  // D138: Claude Code against DeepSeek's Anthropic-compatible API, signed in with the owner's own DeepSeek key. A fixed list of two: the
  // names on DeepSeek's Anthropic-API page (2026-12-17); any other non-Claude name is a 400 there, so the first release's deepseek-chat and
  // deepseek-reasoner are retired (agents on them move to the default at start-up).
  deepseek: { name: "DeepSeek", models: ["deepseek-flash", "deepseek-v4-pro"], retired: ["deepseek-chat", "deepseek-reasoner"] },
  // #558: Claude Code against a model server the owner runs (vLLM, Ollama: POST /v1/messages). No fixed list: the models are whatever
  // the registered endpoint lists. An endpoint is a provider account (#474) with a baseUrl; see LocalEndpoint.
  gemini: { name: "Gemini", models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-pro-preview", "gemini-3-flash-preview"] },
  local: { name: "Local model", models: [], accountList: true },
};

export const defaultModel = (providerId: string): string | undefined => PROVIDERS[providerId]?.models[0];
/**
 * D148 (owner, 2026-12-18: "no need to default to claude"): the order a default provider is picked in, HR's and a new hire's on
 * the server and the Hire form's on the web. Only a signed-in provider is ever picked; with none, nothing is.
 */
export const PROVIDER_ORDER: readonly string[] = Object.keys(PROVIDERS);
/** The first signed-in provider in PROVIDER_ORDER, or undefined when none is. */
export const firstSignedIn = (signedIn: readonly string[] | ((providerId: string) => boolean)): string | undefined => {
  const has = typeof signedIn === "function" ? signedIn : (id: string) => signedIn.includes(id);
  return PROVIDER_ORDER.find((id) => has(id));
};
/** D123: whether a model of this provider can be used now (its request shape is checked); true for a provider with no such list. */
export const modelSupported = (providerId: string, model: string): boolean => { const s = PROVIDERS[providerId]?.supported; return !s || s.includes(model); };
/** D123: the plain reason a listed model can't be used yet. */
export const modelNotSupportedText = (providerId: string, model: string): string => {
  const p = PROVIDERS[providerId];
  return `${p?.name ?? providerId}'s ${model} isn't supported in Orcie yet: the platform hasn't checked what its requests look like. Pick ${(p?.supported ?? []).join(" or ")}.`;
};

export interface ProviderModelsView {
  readonly id: string;
  readonly name: string;
  /** The owner has signed in to it on this server: only these can be chosen when hiring. */
  readonly signedIn: boolean;
  readonly models: readonly string[];
  readonly defaultModel: string;
  /** D123: listed models that can't be hired or switched to yet ("not supported yet"); left out when there are none. */
  readonly unsupported?: readonly string[];
}

export type ProviderRefusal = "account_not_for_provider" | "model_not_for_provider" | "provider_via_resources" | "provider_not_signed_in" | "model_not_supported";

/**
 * Signing in to a provider from the web (P1, Settings → AI providers), D49. OpenAI signs in only with the owner's ChatGPT
 * account, by device code, never an API key (owner, request #7, 2026-12-05). Works from any browser, a phone included.
 *
 * All owner only (session, CSRF), and two-step sign-in set up and passed (403 `2fa_required`).
 * POST /api/providers/:id/signin -> 200 DeviceSignInStart. The page shows `userCode` and a link to `verificationUrl` (always
 *   https on auth.openai.com; the server refuses any other). `userCode` is in this response only: never in a poll, log or
 *   audit row. Keep it out of browser storage and clear it when the flow ends. One flow at a time: a second POST while one is
 *   waiting gets 409 `signin_in_progress` and starts nothing, even from the session that started it (cancel it first).
 * GET /api/providers/:id/signin/:flow -> 200 { status: DeviceSignInStatus }. Poll every few seconds until it isn't "waiting".
 *   "done": signed in; GET /api/providers then shows the provider with kind "chatgpt". "expired": the code ran out (after
 *   `expiresAt`). "denied": OpenAI refused it. 404 for a flow id that isn't this session's (another device's included).
 * DELETE /api/providers/:id/signin/:flow -> 204 cancels this session's flow; 404 otherwise.
 * Gemini (D103) signs in with the owner's Google account by pasting a code, not by device code: POST /api/providers/gemini/signin
 * -> 200 {url}: the owner opens it, signs in, and Google shows a code. PUT /api/providers/gemini/signin {code} -> 204 once signed in
 * (GET /api/providers then shows kind "google"); 400 {code: "no_flow" | "bad_code" | "exchange_failed" | "no_project"} otherwise.
 * One flow per session, ten minutes; DELETE /api/providers/gemini/signin cancels it. The tokens never leave the server.
 * DELETE /api/providers/:id/signin -> 204 cancels this session's own waiting flow without its id (after a reload or a closed
 *   tab, so the owner isn't locked out by 409 until the code expires); 404 if this session has none. Never another session's.
 * DELETE /api/providers/:id -> 204 signs out: the sign-in is deleted; agents keep their records, and their turns are refused
 *   until the owner signs in again.
 * PUT /api/providers/:id: OpenAI takes no API key; refused with `sign_in_with_chatgpt`. Claude: see the pasted token below (D59).
 * The tokens stay on the server (CredentialStore, mode 0600) and are never returned, logged, audited or sent to a container.
 * Audited: provider.signin_started, then provider.signed_in, provider.signin_expired or provider.signin_denied; provider.signed_out.
 *
 * Refusals (`code`; status 400 unless noted):
 *   provider_unknown         404  no such provider on this server.
 *   sign_in_not_here              this provider signs in another way (Claude: `orcie setup` on the server's machine).
 *   sign_in_with_chatgpt          PUT with an API key.
 *   2fa_required             403  two-step sign-in not set up and passed in this session.
 *   signin_in_progress       409  a flow is already waiting.
 *   device_code_unavailable  503  OpenAI has turned sign-in by code off: run `orcie provider signin openai --browser` on the
 *                                 computer running Orcie. The server never falls back to another flow by itself.
 *   provider_unreachable     502  OpenAI could not be reached, or answered with something unusable (a link off its host included).
 */
export interface DeviceSignInStart { readonly accountId?: string; readonly id: string; readonly verificationUrl: string; readonly userCode: string; readonly expiresAt: string }
export type DeviceSignInStatus = "waiting" | "done" | "expired" | "denied";
export type ProviderCredentialRefusal = "provider_unknown" | "sign_in_not_here" | "sign_in_with_chatgpt" | "2fa_required" | "signin_in_progress" | "device_code_unavailable" | "provider_unreachable" | "token_invalid" | "bad_request";

/**
 * Claude sign-in by pasted token (D59 step 1). The owner runs `claude setup-token` on any computer and pastes what it prints.
 *
 * PUT /api/providers/claude with exactly `{ "token": string }` -> 204, no body; nothing about the token ever comes back. The new
 *   token is used on each agent's next turn, with no restart: agents shown as `provider_signed_out` clear at once (a status event).
 * DELETE /api/providers/claude -> 204 signs out.
 * Both: owner only (session, CSRF) and two-step sign-in set up and passed (403 `2fa_required`). The terminal command
 *   `orcie provider signin claude` stays for owners without two-step sign-in.
 * Refusals (`code`, none ever repeating the input): 403 `2fa_required`; 400 `token_invalid` (fails the check below);
 *   400 `bad_request` (any other field, not JSON, or a raw body over CLAUDE_TOKEN_BODY_MAX bytes, refused before cleaning);
 *   404 `provider_unknown`.
 * Audited: `provider.signed_in` / `provider.signin_failed` / `provider.signed_out`, with the provider id only.
 *
 * Page, server and CLI check the same way: `normalizeClaudeToken`, then CLAUDE_TOKEN_PATTERN. Only subscription (`oat`) tokens:
 * an API key (`sk-ant-api…`) is refused, so billing never moves from the subscription to an API account without a choice.
 */
export const CLAUDE_TOKEN_PATTERN = /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}$/;
export const CLAUDE_TOKEN_MAX = 2000;
export const CLAUDE_TOKEN_BODY_MAX = 8192;

/** Removes ASCII whitespace anywhere (a trailing newline, a terminal's line wraps). Nothing else is changed or "fixed". */
export const normalizeClaudeToken = (s: string): string => s.replace(/[ \t\r\n\f\v]+/g, "");

/** True when the cleaned value is a Claude subscription token as `claude setup-token` prints it. */
export const isClaudeToken = (cleaned: string): boolean => cleaned.length <= CLAUDE_TOKEN_MAX && CLAUDE_TOKEN_PATTERN.test(cleaned);

/** The fixed text for `token_invalid`: says what's expected, never what was sent. */
export const CLAUDE_TOKEN_HINT = "Paste the token that `claude setup-token` printed (it starts with sk-ant-oat).";

/**
 * #385: building a provider's agent image from the web (Settings → AI providers). Owner only, two-step passed.
 * POST /api/providers/:id/setup -> 202 ProviderSetupStatus. Starts the build, or retries one that failed. A second POST while a
 *   build runs starts nothing and returns the current state (still 202). A provider that is already ready returns 200 `ready`.
 * GET /api/providers/:id/setup -> 200 ProviderSetupStatus.
 * Both: 404 `provider_unknown` for a provider this install doesn't know; only providers the install lists as set-up-able build.
 * Each change is also sent on the owner's stream as a `provider-setup` event with this body plus `providerId`.
 * `error` is plain words (never a stack trace). Audited: provider.setup_started, provider.setup_done, provider.setup_failed.
 */
export type ProviderSetupState = "idle" | "building" | "ready" | "failed";
export const PROVIDER_SETUP_STEPS = ["pull", "build", "bootstrap", "verify"] as const;
export type ProviderSetupStepId = (typeof PROVIDER_SETUP_STEPS)[number];
/** Why a setup failed, for the page to word in the owner's language. `error` keeps the plain English text. */
export const PROVIDER_SETUP_ERROR_CODES = ["build_failed", "verify_failed", "interrupted", "unknown"] as const;
export type ProviderSetupErrorCode = (typeof PROVIDER_SETUP_ERROR_CODES)[number];
export interface ProviderSetupStatus {
  readonly state: ProviderSetupState;
  readonly steps: readonly ProviderSetupStepId[];
  /** 0-based index of the step being worked on (the last one when ready). */
  readonly step: number;
  /** 0..100 over the whole setup. */
  readonly percent: number;
  readonly error?: string;
  /** Present with `error` when state is failed. build_failed: Docker or the image build failed; verify_failed: built but not usable;
   *  interrupted: the build was stopped (timed out or killed); unknown: anything else. */
  readonly errorCode?: ProviderSetupErrorCode;
}

/**
 * #474: several accounts (or API keys) per provider; each agent picks the one it uses. Owner only, CSRF, two-step passed.
 * GET /api/providers/:id/accounts -> 200 ProviderAccountsView { accounts }, oldest first. 404 `provider_unknown`.
 * Add: the existing sign-in / key flow with `label` in its body (POST /api/providers/:id/signin, PUT /api/providers/gemini/signin,
 *   PUT /api/providers/:id with a key). A `label` makes a NEW account and never replaces one; the flow's own answers carry the new
 *   account's `accountId` (DeviceSignInStart.accountId; the done status and the 204 stay as they are; a key pasted with a label answers 200 {accountId}).
 *   Without `label` the flow acts on the account labelled "Default" (made if none), as before.
 * PATCH /api/providers/:id/accounts/:accountId {label} -> 200 {account}: rename. 404 `account_unknown`.
 * DELETE /api/providers/:id/accounts/:accountId -> 204: signs that account out. Agents using it keep their records and
 *   their turns are refused as for a signed-out provider (status `provider_signed_out`, shown in Needs-you each); they are
 *   never moved to another account. DELETE /api/providers/:id signs out every account of the provider.
 *   Needs-you [automapal-orcie-be-3, #474 5b]: while an agent's non-Default account is signed out, GET /api/requests has one
 *   open card for it (agent "platform", kind "input", detail {kind: "provider_signed_out", agentId, providerId, accountId});
 *   the server dismisses it once the agent can run again (signed back in, moved to another account, or laid off).
 * `label`: 1 to PROVIDER_ACCOUNT_LABEL_MAX characters after trimming, unique per provider (409 `label_taken`); 400 `bad_label`.
 * Migration: each provider's existing login is the account "Default"; every existing agent points at it.
 * Agents: AgentView.providerAccountId; CreateAgentBody.providerAccountId and SetResourcesBody.providerAccountId choose it
 *   (absent on hire: the provider's first signed-in account). 400 `account_not_for_provider` (not that provider's, or unknown),
 *   400 `provider_not_signed_in` (that account is signed out). Changing the account of an agent is a provider switch (D100):
 *   turns finish, then the container restarts. Usage rows carry providerAccountId.
 * Audited (provider id and account id and label only, never a credential): provider.account_added, provider.account_removed,
 *   agent.account_changed (from -> to).
 */
export const PROVIDER_ACCOUNT_LABEL_MAX = 60;
export type ProviderAccountKind = "oauth" | "key";
export interface ProviderAccount {
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  readonly signedIn: boolean;
  readonly kind: ProviderAccountKind;
  readonly addedAt: string;
}
export interface ProviderAccountsView { readonly accounts: readonly ProviderAccount[] }
export interface RenameProviderAccountBody { readonly label: string }
export type ProviderAccountRefusal = "account_unknown" | "label_taken" | "bad_label";
/** Trimmed label, or undefined when it is empty or too long. */
export const normalizeAccountLabel = (s: string): string | undefined => {
  const t = s.trim();
  return t.length >= 1 && [...t].length <= PROVIDER_ACCOUNT_LABEL_MAX ? t : undefined;
};

/**
 * #558: a local model endpoint (provider id "local"). It is a provider account (#474) that also has an address and the models it lists.
 * Owner only, CSRF, two-step passed. The endpoint is stored only when the probe passes; the address is fixed at registration.
 * POST /api/providers/local/accounts {label, baseUrl, key?} -> 200 {account: LocalEndpoint}. The probe: GET /v1/models, then a 1-token
 *   POST /v1/messages, then one tool-call round trip per model. 400 `local_bad_url` (address rules), 502 `local_unreachable`,
 *   502 `local_not_anthropic_api` (it answers, but not the Anthropic Messages API); 502 `local_openai_only` (#562: /v1/messages fails
 *   but /v1/models or /v1/chat/completions answers, as on NVIDIA NIM; the refusal text names the next step: put an Anthropic-API bridge
 *   such as LiteLLM in front and register the bridge's address, see docs/local-models/openai-bridge.md); 409 `label_taken`, 400 `bad_label`.
 *   There is no Codex-runner or built-in OpenAI translation path for local models: an OpenAI-only server is used through the owner's bridge.
 * POST /api/providers/local/accounts/:accountId/check -> 200 {account}: probe again (models and `toolsOk` refreshed); the same refusals.
 * PATCH /api/providers/local/accounts/:accountId {label?, key?} (at least one) -> 200 {account}: edit. `key` "" removes the key, any other
 *   string replaces it; a key change is probed first (the same refusals) and nothing is stored if the probe fails. The address can't be
 *   changed: remove the endpoint and add it again. 404 `account_unknown`, 409 `label_taken`, 400 `bad_label`, 400 `bad_request`.
 * GET /api/providers/local/accounts -> LocalEndpointsView; DELETE .../:accountId -> 204 (as #474). The key and the address are never
 *   sent to a container: the agent only knows the server's tunnel.
 * Address rules: https anywhere; plain http only to a private, loopback or `.local` address; link-local and metadata addresses
 *   (169.254.0.0/16, fd00:ec2::254) are refused; no redirects; resolved once per call and pinned to that IP (no DNS rebinding).
 * Only POST /v1/messages goes upstream, and its model must equal the hired model. No silent fallback: an endpoint that is down fails
 *   the turn with "Local model <label> can't be reached" (Needs-you, status `local_unreachable`), never on another provider.
 * Usage: local calls count tokens and are priced at 0.
 * Audited (id, label only; never the key or the address's credentials): provider.local_added, provider.local_checked,
 *   provider.local_edited (adds "key" when the key changed), provider.account_removed.
 */
export interface LocalEndpoint extends ProviderAccount {
  readonly baseUrl: string;
  readonly hasKey: boolean;
  readonly models: readonly string[];
  /** Per model: whether the probe's tool-call round trip worked. A model that failed is listed but marked. */
  readonly toolsOk: Readonly<Record<string, boolean>>;
  readonly lastCheck: string;
}
export interface LocalEndpointsView { readonly accounts: readonly LocalEndpoint[] }
export interface AddLocalEndpointBody { readonly label: string; readonly baseUrl: string; readonly key?: string }
export interface EditLocalEndpointBody { readonly label?: string; readonly key?: string }
export type LocalEndpointRefusal = "local_unreachable" | "local_not_anthropic_api" | "local_openai_only" | "local_bad_url";
