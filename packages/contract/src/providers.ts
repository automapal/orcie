// The AI providers an agent can run on, and their models (plan row P, P0: owner's rule, 2026-12-04).
//
// Hiring picks a provider, then one of its models. After the hire the provider is fixed: the model can change only to another
// of the same provider's models, and switching provider means hiring a new agent.
//
// GET /api/models (owner only) -> ModelsView: every shipped provider, signed in or not, with its built-in models.
//
// Refusals (400, `code`):
//   model_not_for_provider  POST /api/agents, HR's hire_agent or PUT /api/agents/:id/resources with a model that is not one of
//                           the provider's (the agent's own provider for a change).
//   provider_fixed          any body that sets or changes `providerId` after the hire: PATCH /api/agents/:id and
//                           PUT /api/agents/:id/resources. Never silently ignored.
//   provider_not_signed_in  a hire (POST /api/agents or HR's hire_agent) for a provider that isn't signed in.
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
}

/**
 * The providers this release ships, by id. P2 adds grok. OpenAI (P1) runs the Codex CLI and lists only models that passed the
 * entry tests (gpt-5.5); a server offers it only once setup has built the Codex image and the owner has signed in with ChatGPT (D49).
 */
export const PROVIDERS: Readonly<Record<string, ProviderInfo>> = {
  claude: { name: "Claude", models: ["sonnet", "opus", "haiku"] },
  openai: { name: "OpenAI", models: ["gpt-5.5"] },
};

export const defaultModel = (providerId: string): string | undefined => PROVIDERS[providerId]?.models[0];

export interface ProviderModelsView {
  readonly id: string;
  readonly name: string;
  /** The owner has signed in to it on this server: only these can be chosen when hiring. */
  readonly signedIn: boolean;
  readonly models: readonly string[];
  readonly defaultModel: string;
}

export type ProviderRefusal = "model_not_for_provider" | "provider_fixed" | "provider_not_signed_in";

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
export interface DeviceSignInStart { readonly id: string; readonly verificationUrl: string; readonly userCode: string; readonly expiresAt: string }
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
 * Claude sign-in from the page, without a terminal (D59 step 2). The server runs `claude setup-token` in a short-lived, locked-down
 * container and relays two things only: the authorize link out, and the code the owner gets back in.
 *
 * POST /api/providers/claude/signin -> 200 ClaudeSignInStart. The page opens `authorizeUrl` (always https://claude.ai/oauth/authorize…;
 *   the server refuses any other host or path). The owner signs in there and copies the code Anthropic shows.
 * POST /api/providers/claude/signin/:flow/code with exactly `{ "code": string }` -> 204 when the token was read and saved (used on the
 *   next turn, no restart). The code is sent to the container once: a second one gets 409 `code_already_sent`.
 * GET /api/providers/claude/signin/:flow -> 200 { status: ClaudeSignInStatus }.
 * DELETE /api/providers/claude/signin/:flow (or …/signin without the id, this session's own waiting flow) -> 204 cancels it and
 *   removes its container.
 * One flow at a time, owned by the session that started it (404 for any other). Each flow ends after CLAUDE_SIGNIN_TTL_MS,
 * whatever happens. Owner only, CSRF and two-step sign-in, as the pasted token.
 * Refusals (`code`, none repeating the input):
 *   signin_in_progress  409  a flow is already waiting; cancel it first.
 *   signin_failed       502  the sign-in tool didn't start or showed no link we accept; paste a token instead.
 *   code_invalid        400  not a code as Anthropic shows it (CLAUDE_SIGNIN_CODE_PATTERN), or not exactly `{code}`.
 *   code_already_sent   409  this flow already took its code.
 *   code_rejected       400  the tool gave no token for that code; the flow has ended, start again.
 *   sign_in_not_here    400  this install can't run the tool (no Docker); paste a token instead.
 * Audited: provider.signin_started, then provider.signed_in, provider.signin_failed, provider.signin_cancelled or
 * provider.signin_expired, with the provider id only.
 */
export interface ClaudeSignInStart { readonly id: string; readonly authorizeUrl: string; readonly expiresAt: string }
export type ClaudeSignInStatus = "waiting" | "done" | "failed" | "expired";
export const CLAUDE_SIGNIN_TTL_MS = 10 * 60_000;
/** The only page the link may open. */
export const CLAUDE_SIGNIN_HOST = "claude.ai";
export const CLAUDE_SIGNIN_PATH = "/oauth/authorize";
/** The code Anthropic's page shows (`<code>#<state>`): letters, digits, `_`, `-`, and one `#`. No spaces or control characters. */
export const CLAUDE_SIGNIN_CODE_PATTERN = /^[A-Za-z0-9_-]{8,400}(#[A-Za-z0-9_-]{1,200})?$/;
export type ClaudeSignInRefusal = "signin_in_progress" | "signin_failed" | "code_invalid" | "code_already_sent" | "code_rejected" | "sign_in_not_here";
