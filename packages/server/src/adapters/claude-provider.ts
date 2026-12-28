import { RESTRICTED_UNSUPPORTED } from "../domain/turns.js";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { findOnPath } from "./platform.js";
import { PROBE_LABEL, probeName } from "./docker-probe.js";
import { CONNECTOR_PROVIDERS, safeHost } from "../domain/activity.js";
import { anthropicRules, createModelLimiter, createProviderCooldown, proxyModelCall, type ModelLimiter, type ModelRules, type ProviderCooldown } from "./model-proxy.js";
import { CLAUDE_TOKEN_HINT, isClaudeToken, normalizeClaudeToken } from "@orcie/contract";
import { accountCredentials, type AccountOf } from "../domain/provider-accounts.js";
import { ProviderTurnError, type AiProvider, type CodeHostAnswer, type ContainerRuntime, type CredentialStore, type FileIO, type LoginState, type SessionRef, type TurnEvent } from "../ports.js";

/** A tool_use id as the CLI makes them; anything else from the container is dropped. */
const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const CLAUDE_PROVIDER_ID = "claude";
/** One NDJSON line from a container is at most this long; longer aborts the turn (D32). */
export const MAX_LINE_BYTES = 1024 * 1024;
/** What a session id looks like; anything else from a container is refused (D32). */
/** #454: a model id as the agent service reports it. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/;
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/**
 * A pasted token, from the terminal or the page (D59): ASCII whitespace removed, then the contract's CLAUDE_TOKEN_PATTERN, the
 * same check on both. Undefined when it isn't one; the input is never echoed. Its alphabet can't break the environment file.
 */
export const cleanPastedToken = (raw: string): string | undefined => { const t = normalizeClaudeToken(raw); return isClaudeToken(t) ? t : undefined; };

/** D59: the page's pasted-token sign-in and sign-out for Claude (PUT / DELETE /api/providers/claude), on the server's store. */
export function claudeProviderKeys(credentials: CredentialStore) {
  return {
    check: cleanPastedToken,
    /** Stores an already checked token (cleanPastedToken). */
    paste: (token: string) => credentials.put("provider", CLAUDE_PROVIDER_ID, token),
    remove: () => credentials.remove("provider", CLAUDE_PROVIDER_ID),
    kind: () => undefined,
  };
}
/** Terminal escape sequences (CSI, OSC, charset selection such as ESC ( B, other two-byte ESC) a TTY program such as the Claude CLI may put in its output. */
const ANSI = String.raw`(?:\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[(-+][ -~]|\x1b[@-Z\\-_])`;
/**
 * #191: a token the terminal wrapped (a line break, maybe styling, then the rest of it on a line of its own). A continuation is a
 * whole line of token characters only, so prose on the next line ("Store this token…") is never taken for part of the token.
 */
const WRAP = String.raw`(?:${ANSI}*[ \t]*\r*\n[ \t]*${ANSI}*[A-Za-z0-9_-]+(?=${ANSI}*[ \t]*(?:\r|\n|$)))*`;
/**
 * #191 QA-1 [automapal-orcie-be-3]: what is shown or logged still has its styling, so the redaction lets an escape sequence sit
 * anywhere in the token, its "sk-ant-" included; extractToken drops styling first, so a token it takes is never shown in the clear.
 */
const STYLED = (chars: string) => [...chars].map((c, i) => `${i ? `${ANSI}*` : ""}${c}`).join("");
const STYLED_WRAP = String.raw`(?:${ANSI}*[ \t]*\r*\n[ \t]*(?:${ANSI}*[A-Za-z0-9_-])+(?=${ANSI}*[ \t]*(?:\r|\n|$)))*`;
const REDACT = new RegExp(String.raw`${STYLED("sk-ant-")}(?:${ANSI}*[A-Za-z0-9_-]){20,}${STYLED_WRAP}`, "g");

/** Output with every token-shaped string hidden, a wrapped one with all its lines, for anything that is shown or logged. */
export const redactTokens = (text: string): string => text.replace(REDACT, "sk-ant-…(hidden)");
/** #1019: words the sign-in tool prints on a line of their own after the token; never taken for a wrapped piece of it. */
const CLI_WORDS = new Set(["Done", "Success"]);
/**
 * Pulls the long-lived subscription token out of the CLI's sign-in output: styling dropped, a wrapped token joined. Only a whole
 * subscription token (the contract's check) counts; anything else is undefined, so the owner is asked to paste it instead (#191).
 */
export const extractToken = (output: string): string | undefined => {
  const m = new RegExp(String.raw`sk-ant-[A-Za-z0-9_-]+${WRAP}`).exec(output.replace(new RegExp(ANSI, "g"), ""));
  if (!m) return undefined;
  const t = normalizeClaudeToken(m[0]);
  // #1019 [automapal-orcie-be]: a word the CLI prints on the line after a whole token ("Done") is the tool talking, not the token's
  // last piece. Only those exact words: any other short line (say "abcdef") may be a real wrapped tail and stays part of the token.
  const lines = m[0].split("\n"), last = lines[lines.length - 1]!.trim(), before = normalizeClaudeToken(lines.slice(0, -1).join(""));
  if (lines.length > 1 && CLI_WORDS.has(last) && isClaudeToken(before)) return before;
  return isClaudeToken(t) ? t : undefined;
};
/** True while the end of streamed output may still be (part of) a token: hold it back from the terminal until it is known. */
const ANSI_ALL = new RegExp(ANSI, "g");
/** An escape sequence cut off at the end of a chunk; the rest of it comes in the next one. */
const ANSI_CUT = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[(-+])?$/;
/**
 * #1019 [automapal-orcie-be]: the tail from "sk-ant" is held, across as many chunks as it takes, while it may still be or grow a
 * token: the token's own line, then only whole lines of token characters (a wrapped token), then a line not yet ended. It is let
 * go once a line rules that out (prose, a blank line), so redacting it then hides the same text as redacting the whole output.
 */
const mayContinueToken = (tail: string): boolean => {
  const lines = tail.replace(ANSI_ALL, "").replace(ANSI_CUT, "").replace(/\r/g, "").split("\n").map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ""));
  if (!/^sk-ant[A-Za-z0-9_-]*$/.test(lines[0]!)) return false;
  return lines.every((l, i) => i === 0 || (i === lines.length - 1 ? /^[A-Za-z0-9_-]*$/ : /^[A-Za-z0-9_-]+$/).test(l));
};

type Line = { type: string; [k: string]: unknown };

export interface ClaudeProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  /** #474: the account an agent uses; its model calls use that account's credential. */
  accountOf?: AccountOf;
  /** The agent's own platform token, which the service in its container checks on every turn. */
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  /** Runs the CLI's interactive sign-in and returns what it printed. Injectable for tests. */
  runSignIn?(): Promise<string>;
  /** What the default sign-in runs (see signInCommand). Default: the host's `claude setup-token`. */
  signInCmd?: { cmd: string; args: string[] };
  /** Fallback when the sign-in tool's output holds no recognisable token (or the tool is missing): asks the owner to paste it. */
  askToken?(): Promise<string | undefined>;
  /** D46: every model call an agent makes through the server, and every refusal (no headers, ever). */
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  /** [automapal-orcie-be-3] D46 betas amendment: a beta dropped from a model call (domain/beta-drops.ts audits it and tells the owner once per name). */
  betaDropped?(agentId: string, name: string): void;
  /** #1007 follow-up [automapal-orcie-be-2]: the cooldown to use, shared with the host tunnel (main.ts); absent: one of its own. */
  cooldown?: ProviderCooldown;
  /** One structured line per upstream model call, for the server log. */
  modelLog?(line: string): void;
  /** D46: the provider's API host; a test points it at a fake. */
  modelUpstream?: string;
}

/**
 * Where `claude setup-token` runs: the host's `claude` when there is one, else (a server install has no npm and no Claude Code on
 * its PATH) the agent image, which has it: `docker run --rm -it --entrypoint claude <image> setup-token`. Nothing is mounted and no
 * credential is passed in. `--log-driver=none`: the printed token must not reach the daemon's log driver (journald, syslog…), which
 * keeps it after --rm (#191). Undefined: neither, so the owner is asked to paste a token.
 * Both programs are given as absolute paths (`claudeBin`, `dockerBin`): under `sudo` the PATH is root's secure_path, which has
 * neither Orcie's private Node nor the user's ~/.local/bin (#213). Without one, the bare name is used.
 */
export function signInCommand(o: { claudeBin?: string; dockerBin?: string; image?: string }): { cmd: string; args: string[] } | undefined {
  if (o.claudeBin) return { cmd: o.claudeBin, args: ["setup-token"] };
  // #1469: named and labelled like a probe, so a run that fails to start is swept at startup instead of staying behind as a
  // Created container with a random name (the last `docker run` of Orcie's without a name).
  if (o.image) return { cmd: o.dockerBin ?? "docker", args: ["run", "--rm", "--name", probeName(), "--label", PROBE_LABEL, "-it", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--log-driver=none", "--entrypoint", "claude", o.image, "setup-token"] };
  return undefined;
}

/** The image whose Claude CLI signs in: Docker mode only; a build-tagged image name (orcie-agent:...) is replaced by this build's agent image. */
export const signInImage = (st: { mode: string; image: string } | undefined, buildAgentImage: string): string | undefined =>
  st && st.mode === "docker" ? (st.image.startsWith("orcie-agent:") ? buildAgentImage : st.image) : undefined;

/** What `orcie provider signin claude` runs: the host CLI, else the agent image, else (or with --paste) straight to the paste prompt. */
export function claudeSignInPlan(o: { paste: boolean; claudeBin?: string; dockerBin?: string; image?: string }): { signInCmd?: { cmd: string; args: string[] }; skipRun: boolean; notice?: string } {
  const plan = o.paste ? undefined : signInCommand({ ...(o.claudeBin ? { claudeBin: o.claudeBin } : {}), ...(o.dockerBin ? { dockerBin: o.dockerBin } : {}), ...(o.image ? { image: o.image } : {}) });
  return { ...(plan ? { signInCmd: plan } : {}), skipRun: !plan,
    ...(!o.paste && !o.claudeBin && plan ? { notice: "The Claude CLI is not on this computer: signing in with the one inside the agent image." } : {}) };
}

/** Folders a program may live in that root's PATH under sudo lacks: the usual installs, the sudo-ing user's own, and Orcie's Node. */
export function extraBinDirs(env: NodeJS.ProcessEnv, nodeDir: string): string[] {
  const home = env["SUDO_USER"] && env["SUDO_USER"] !== "root" ? `/home/${env["SUDO_USER"]}` : env["HOME"];
  return [...(home ? [`${home}/.local/bin`, `${home}/.claude/local`, `${home}/.npm-global/bin`] : []),
    "/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin", "/snap/bin", nodeDir];
}

/** The absolute path of a program (`claude`, `docker`): the one named in `override`, else the PATH, else extraBinDirs. */
export function locateBin(name: string, o: { env: NodeJS.ProcessEnv; nodeDir: string; exists: (p: string) => boolean; override?: string }): string | undefined {
  if (o.override && o.exists(o.override)) return o.override;
  return findOnPath(name, { os: process.platform, path: o.env["PATH"] ?? "", exists: o.exists }, extraBinDirs(o.env, o.nodeDir));
}

const runCliSignIn = (c: { cmd: string; args: string[] } = { cmd: "claude", args: ["setup-token"] }) => new Promise<string>((resolve, reject) => {
  const child = spawn(c.cmd, c.args, { stdio: ["inherit", "pipe", "inherit"] });
  let out = ""; let pending = ""; let cut = "";
  // #191: the owner sees the tool's output, but never the token itself: it goes to the provider store, not the terminal or a service log.
  const echo = (text: string) => { process.stdout.write(redactTokens(text)); };
  child.stdout.on("data", (d: Buffer) => {
    const raw = d.toString(); out += raw;
    // #191 QA-1 [automapal-orcie-be-3]: styling is dropped before the hold below looks for "sk-ant", so an escape sequence inside the
    // token (or its "sk-ant") can't slip it past the hold; one cut off at the end of a chunk waits for the rest of it.
    let s = cut + raw; const c = ANSI_CUT.exec(s); cut = c ? c[0] : ""; if (cut) s = s.slice(0, -cut.length);
    pending += s.replace(ANSI_ALL, "");
    // Show text at once (a prompt has no newline), but hold back anything that may be, or become, a token.
    const at = pending.lastIndexOf("sk-ant");
    let keep = "";
    if (at >= 0) { if (mayContinueToken(pending.slice(at))) { keep = pending.slice(at); pending = pending.slice(0, at); } }
    else for (let k = 5; k >= 1; k--) if (pending.endsWith("sk-ant".slice(0, k))) { keep = pending.slice(-k); pending = pending.slice(0, -k); break; }
    if (pending) echo(pending);
    pending = keep;
  });
  child.on("error", reject);
  child.on("close", (code) => { pending += cut.replace(ANSI_ALL, ""); cut = ""; if (pending) echo(pending); pending = ""; return code === 0 ? resolve(out) : reject(new Error(`claude sign-in exited with code ${code}`)); });
});

export function createClaudeProvider(opts: ClaudeProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter(), cooldown = opts.cooldown ?? createProviderCooldown(); // #1007: one cooldown per account after a 429
  return {
    id: CLAUDE_PROVIDER_ID,
    async signIn() {
      let found: string | undefined; let failure: unknown;
      try { found = extractToken(await (opts.runSignIn ?? (() => runCliSignIn(opts.signInCmd)))()); } catch (e) { failure = e; }
      // The real tool's output format is not guaranteed: if no token was recognised, the owner can paste it (never echoed or logged).
      let token = found;
      if (!token && opts.askToken) {
        const raw = await opts.askToken();
        const pasted = raw === undefined ? undefined : cleanPastedToken(raw);
        if (raw !== undefined && pasted === undefined) throw new Error(`that is not a Claude token. ${CLAUDE_TOKEN_HINT}`);
        token = pasted;
      }
      if (!token) throw failure instanceof Error ? failure : new Error("sign-in finished but no token was found in its output");
      opts.credentials.put("provider", CLAUDE_PROVIDER_ID, token);
    },
    async checkLogin(): Promise<LoginState> {
      return opts.credentials.get("provider", CLAUDE_PROVIDER_ID) ? "ok" : "missing";
    },
    runTurn: (input) => runContainerTurn({ providerId: CLAUDE_PROVIDER_ID, runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, limiter, cooldown, cooldownKey: opts.accountOf?.(input.agentId) ?? "",
      credential: () => accountCredentials(opts.credentials, opts.accountOf?.(input.agentId)).get("provider", CLAUDE_PROVIDER_ID), rules: anthropicRules(opts.modelUpstream), ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}), ...(opts.modelLog ? { modelLog: opts.modelLog } : {}),
      ...(opts.betaDropped ? { betaDropped: opts.betaDropped } : {}) }, input),
  };
}

type TurnInput = Parameters<AiProvider["runTurn"]>[0];
/** What a turn in an agent container needs; shared by every provider whose CLI runs behind our agent service (Claude, Codex). */
export interface ContainerTurnDeps {
  providerId: string;
  /** D150: the runtime named on the container's /turn (e.g. `dsh` for DeepSeek agents); undefined: the image's default runner. */
  agentRuntime?: string;
  runtime: ContainerRuntime;
  agentToken(agentId: string): string | undefined;
  fetch: typeof fetch;
  /** Per agent, across all its turns. */
  limiter: ModelLimiter;
  /** #1007: the provider's cooldown after a 429 (shared by its agents) and this agent's key in it (its account). */
  cooldown?: ProviderCooldown; cooldownKey?: string;
  /** The stored credential, per model call; may refresh it first (ChatGPT sign-in). */
  credential(): string | undefined | Promise<string | undefined>;
  rules: ModelRules;
  /** #558: the model calls go here instead of `fetch` (a local endpoint, pinned to the address that was checked). */
  upstreamFetch?: typeof fetch;
  /** #558: set for a local agent: when its endpoint cannot be reached the turn fails with this label, and nothing else is tried. */
  localLabel?: string;
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  betaDropped?(agentId: string, name: string): void;
  modelLog?(line: string): void;
  /** D61: how long the /turn stream may go without a byte (tests shorten it). */
  idleMs?: number;
}

/**
 * D61: the agent service sends a ping line every 30 s, so a live turn is never quiet for long; a stream with nothing for this
 * long (a hung or dead container) ends the turn with TURN_QUIET_ERROR. Node's fetch has its own 5-minute body timeout, which
 * cut long quiet turns ("terminated") before the ping existed; this shorter limit always fires first.
 */
export const TURN_IDLE_MS = 120_000;
export { RESTRICTED_UNSUPPORTED };
/** A restricted (chat-only) reply asks the model for at most this many output tokens, enforced in the model proxy. */
export const RESTRICTED_MAX_TOKENS = 1024;
export const TURN_QUIET_ERROR = "the agent stopped responding (nothing for 2 minutes)";

/** Whether the agent's container has stopped: checked again shortly after, since the runtime can lag the process by a moment. */
async function containerGone(t: Pick<ContainerTurnDeps, "runtime">, agentId: string, settleMs = CONTAINER_SETTLE_MS): Promise<boolean> {
  const down = async () => { try { return (await t.runtime.inspect(agentId)).state !== "running"; } catch { return false; } };
  if (await down()) return true;
  if (settleMs <= 0) return false;
  await new Promise((r) => setTimeout(r, settleMs));
  return down();
}
export const CONTAINER_SETTLE_MS = 750;

/** One turn: POST /turn to the agent's service, then its NDJSON lines (text, tools, usage, tool calls, D46 model calls). */
export function runContainerTurn(t: ContainerTurnDeps, input: TurnInput): ReturnType<AiProvider["runTurn"]> {
  let resolveSession!: (s: SessionRef) => void; let rejectSession!: (e: unknown) => void;
  const session = new Promise<SessionRef>((res, rej) => { resolveSession = res; rejectSession = rej; });
  session.catch(() => {}); // the stream's own error is the one the caller sees
  async function* events(): AsyncGenerator<TurnEvent> {
    const abort = new AbortController(); // stops the request when a stream breaks a limit or the caller stops reading
    // Stop: closing the request makes the agent service kill the CLI in the container, even mid-thought with no line coming.
    const onStop = () => abort.abort();
    if (input.signal?.aborted) abort.abort(); else input.signal?.addEventListener("abort", onStop, { once: true });
    let unreachable = false; // #558: a model call could not connect to the local endpoint
    try {
      const info = await t.runtime.inspect(input.agentId);
      if (info.state !== "running") throw new ProviderTurnError("agent container is not running", "container_down", { cause: "not_running" });
      if (!info.hostPort) throw new ProviderTurnError("agent container has no published port", "container_down", { cause: "no_port" });
      const token = t.agentToken(input.agentId);
      if (!token) throw new Error("agent has no token");
      // C3 (QA): before any restricted prompt leaves the server, ask the image whether it really runs restricted turns. Asked every
      // time, never cached; only `restricted === true` passes, so an old image (404), a runner that can't (false) or garbage refuses.
      if (input.restricted === true) {
        const cap = await t.fetch(`http://127.0.0.1:${info.hostPort}/capabilities${t.agentRuntime !== undefined ? `?runtime=${encodeURIComponent(t.agentRuntime)}` : ""}`, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal }).catch(() => undefined);
        const body = cap && cap.ok ? ((await cap.json().catch(() => undefined)) as { restricted?: unknown } | undefined) : undefined;
        if (!body || body.restricted !== true) throw new Error(RESTRICTED_UNSUPPORTED);
      }
      // A container that doesn't take the connection is down (commander item 3b); a Stop is not.
      const r = await t.fetch(`http://127.0.0.1:${info.hostPort}/turn`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        signal: abort.signal,
        body: JSON.stringify({ prompt: input.prompt, model: input.model, ...(input.images && input.images.length > 0 ? { images: input.images } : {}), ...(input.sessionRef ? { sessionId: input.sessionRef.value } : {}), ...(input.system ? { system: input.system } : {}), web: input.web === true, browser: input.browser === true, serverDecides: true, ...(t.providerId !== CLAUDE_PROVIDER_ID ? { limited: true } : {}), ...(input.restricted === true ? { restricted: true } : {}), ...(input.relaxed === true && input.restricted !== true ? { relaxed: true } : {}), ...(input.skills && input.skills.length > 0 && input.restricted !== true ? { skills: [...input.skills] } : {}), ...(input.connectorTools && input.connectorTools.length > 0 && input.restricted !== true && CONNECTOR_PROVIDERS.has(t.providerId) ? { connectorTools: input.connectorTools } : {}), ...(t.agentRuntime !== undefined ? { runtime: t.agentRuntime } : {}) }),
      }).catch((e: unknown) => { throw abort.signal.aborted ? e : new ProviderTurnError("the agent container did not answer", "container_down", { cause: "no_connect", port: info.hostPort ?? 0 }); });
      if (!r.ok || !r.body) throw new ProviderTurnError(`agent service answered ${r.status}`, "container_down", { cause: "http", status: r.status });
      // Second check: the stream itself must say it ran restricted (the header comes from the same code path that dropped the tools).
      if (input.restricted === true && r.headers.get("x-orcie-restricted") !== "1") { abort.abort(); throw new Error(RESTRICTED_UNSUPPORTED); }
      let sessionValue = input.sessionRef?.value;
      const base = `http://127.0.0.1:${info.hostPort}`;
      const answer = (id: string, body: { ok: boolean; result?: string; error?: string }) =>
        t.fetch(`${base}/toolresult`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) }).catch(() => undefined);
      // D46: a model call runs beside the stream too; it is cut when its CLI gives up or the turn ends.
      const modelCalls = new Map<string, AbortController>();
      let lastUpstream = 0; // the provider's last answer in this turn: a 429 before the turn fails makes it a usage limit
      let resumeAt: number | undefined; // #1007: when that limit resets, if the provider or the cooldown said
      const runModel = (l: Line) => {
        const id = String(l["id"]);
        if (modelCalls.has(id)) return;
        const ac = new AbortController(); modelCalls.set(id, ac);
        const signal = AbortSignal.any([abort.signal, ac.signal]);
        void proxyModelCall({
          fetch: t.fetch, base, agentToken: token, agentId: input.agentId, hiredModel: input.model, limiter: t.limiter,
          // D46: web search exactly when the agent's web setting is on, read on each call (5165349; taint does not apply).
          webAllowed: () => (input.webNow ? input.webNow() : input.web === true),
          credential: t.credential,
          rules: t.rules,
          ...(t.modelAudit ? { audit: t.modelAudit } : {}),
          ...(t.betaDropped ? { betaDropped: t.betaDropped } : {}),
          ...(t.modelLog ? { log: t.modelLog } : {}),
          ...(input.restricted === true ? { maxTokens: RESTRICTED_MAX_TOKENS } : {}),
          onUpstreamStatus: (status, at) => { lastUpstream = status; resumeAt = status === 429 ? at : undefined; },
          ...(t.cooldown ? { cooldown: t.cooldown, cooldownKey: t.cooldownKey ?? "" } : {}),
          ...(t.upstreamFetch ? { upstreamFetch: t.upstreamFetch } : {}),
          onUnreachable: () => { unreachable = true; },
        }, { id, provider: String(l["provider"]), method: String(l["method"]), path: String(l["path"]), headers: l["headers"], length: l["length"] }, signal)
          .catch(() => undefined).finally(() => modelCalls.delete(id));
      };
      // D63: file bytes go host to container on the agent token; the container never reaches the server.
      const auth = { Authorization: `Bearer ${token}` };
      const io: FileIO = {
        async push(id, name, bytes) {
          const r = await t.fetch(`${base}/files/in/${encodeURIComponent(id)}?name=${encodeURIComponent(name)}`, { method: "PUT", headers: { ...auth, "Content-Type": "application/octet-stream" }, body: new Uint8Array(bytes), signal: abort.signal });
          const j = (await r.json().catch(() => ({}))) as { path?: unknown; error?: unknown };
          if (r.status !== 200 || typeof j.path !== "string") throw new Error(typeof j.error === "string" ? j.error.slice(0, 200) : "the file could not be saved in your storage");
          return j.path.slice(0, 400);
        },
        async pull(path, maxBytes) {
          const r = await t.fetch(`${base}/files/out?path=${encodeURIComponent(path)}&max=${maxBytes}`, { headers: auth, signal: abort.signal });
          if (r.status !== 200 || !r.body) {
            const j = (await r.json().catch(() => ({}))) as { error?: unknown };
            throw new Error(typeof j.error === "string" ? j.error.slice(0, 200) : "the file could not be read");
          }
          const raw = r.headers.get("x-orcie-file-name") ?? "";
          let name = "file"; try { name = decodeURIComponent(raw) || "file"; } catch { /* keep "file" */ }
          return { name, body: Readable.fromWeb(r.body as import("node:stream/web").ReadableStream<Uint8Array>) };
        },
      };
      // A tool call runs beside the stream (the CLI waits for the answer while the stream stays open); it is refused unless the caller gave a handler.
      const runCall = (id: string, name: string, args: unknown) => {
        if (!input.onToolCall) { void answer(id, { ok: false, error: "tools are not available" }); return; }
        input.onToolCall(name, args, io).then((result) => answer(id, { ok: true, result }), (e: unknown) => answer(id, { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : "tool failed" }));
      };
      // D37 rule 1: every call the CLI's PreToolUse hook passes on is decided here. No decide function means no rule beyond the
      // agent service's own (no vault in this turn). An answer that fails to arrive leaves the hook to refuse on its own timeout.
      const answerDecision = (id: string, tool: string, decInput: unknown) => {
        let d: { allow: boolean; reason?: string };
        try { d = input.decide ? input.decide(tool, decInput) : { allow: true }; } catch { d = { allow: false, reason: "the platform could not decide" }; }
        void t.fetch(`${base}/decideresult`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ id, allow: d.allow === true, ...(d.reason ? { reason: d.reason.slice(0, 300) } : {}) }) }).catch(() => undefined);
      };
      // D66: git's credential helper in the container asks for a code-host credential. Answered only for this turn's agent, on
      // its own container's port with the agent token; a refusal (no codeHost, not granted, excluded) is an empty answer, with the
      // refusal's code when there is one (#1017), which git's helper shows so the turn can say why.
      const answerCredential = (id: string, host: string, path: string | undefined) => {
        let c: CodeHostAnswer;
        try { c = input.codeHost?.(host, path); } catch { c = undefined; }
        const body = c && "password" in c ? { id, username: c.username, password: c.password } : c ? { id, refused: c.refused, ...(c.entries?.length ? { entries: c.entries } : {}) } : { id };
        void t.fetch(`${base}/credentialresult`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
      };
      const decoder = new TextDecoder(); let buf = "";
      const handle = function* (raw: string): Generator<TurnEvent> {
        let l: Line;
        try { l = JSON.parse(raw) as Line; } catch { return; }
        if (l.type === "ping") return; // D61: keeps the stream alive; never an event, never in the activity log
        if (l.type === "session") {
          if (typeof l["id"] !== "string" || !SESSION_ID.test(l["id"])) throw new Error("agent service sent an invalid session id");
          sessionValue = l["id"];
        }
        else if (l.type === "text" && typeof l["text"] === "string") yield { type: "text", text: l["text"] };
        else if (l.type === "thinking" && typeof l["text"] === "string") yield { type: "thinking", text: l["text"] };
        else if (l.type === "tool" && typeof l["name"] === "string") {
          const host = safeHost(l["host"]); // re-checked here: the container is not trusted to send only a host
          const id = typeof l["id"] === "string" && TOOL_USE_ID.test(l["id"]) ? l["id"] : undefined;
          // D150: the call's arguments (bounded by the agent) for the owner's on-demand detail; the server redacts them.
          const input = typeof l["input"] === "string" && l["input"] !== "" ? l["input"] : undefined;
          yield { type: "tool", name: l["name"], summary: typeof l["summary"] === "string" ? l["summary"] : "", ...(host ? { host } : {}), ...(id ? { id } : {}), ...(input !== undefined ? { input } : {}) };
        }
        else if (l.type === "tool_end" && typeof l["id"] === "string" && TOOL_USE_ID.test(l["id"]) && typeof l["ok"] === "boolean") {
          const reason = l["reason"] === "refused" || l["reason"] === "error" ? l["reason"] : undefined;
          const output = typeof l["output"] === "string" && l["output"] !== "" ? l["output"] : undefined;
          const exitCode = typeof l["exitCode"] === "number" && Number.isSafeInteger(l["exitCode"]) && l["exitCode"] !== 0 ? l["exitCode"] : undefined;
          const signal = typeof l["signal"] === "string" && /^[A-Za-z0-9+_-]{1,32}$/.test(l["signal"]) ? l["signal"] : undefined;
          const errorSummary = typeof l["errorSummary"] === "string" && l["errorSummary"] !== "" && l["ok"] === false && signal === undefined && exitCode === undefined
            ? l["errorSummary"].slice(0, 200) : undefined;
          yield { type: "tool_end", id: l["id"], ok: l["ok"], ...(!l["ok"] && reason ? { reason } : {}), ...(output !== undefined ? { output } : {}), ...(signal !== undefined ? { signal } : {}), ...(signal === undefined && exitCode !== undefined ? { exitCode } : {}), ...(errorSummary !== undefined ? { errorSummary } : {}) };
        }
        else if (l.type === "usage") {
          // #374: read the four buckets (older images send only input/output; missing buckets are 0) and keep an estimated flag.
          const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
          yield { type: "usage", inputTokens: n(l["inputTokens"]), cacheWriteTokens: n(l["cacheWriteTokens"]), cacheReadTokens: n(l["cacheReadTokens"]), outputTokens: n(l["outputTokens"]), ...(l["estimated"] === true ? { estimated: true } : {}) };
        }
        else if (l.type === "ran" && typeof l["model"] === "string" && MODEL_ID.test(l["model"])) yield { type: "ran", model: l["model"] };
        else if (l.type === "models" && Array.isArray(l["models"])) {
          const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
          const models = (l["models"] as unknown[]).slice(0, 8).flatMap((m) => {
            const o = m as Record<string, unknown> | null;
            return o && typeof o["model"] === "string" && MODEL_ID.test(o["model"])
              ? [{ model: o["model"], inputTokens: n(o["inputTokens"]), cacheWriteTokens: n(o["cacheWriteTokens"]), cacheReadTokens: n(o["cacheReadTokens"]), outputTokens: n(o["outputTokens"]) }] : [];
          });
          if (models.length > 0) yield { type: "models", models };
        }
        else if (l.type === "model_request" && typeof l["id"] === "string" && typeof l["path"] === "string" && typeof l["method"] === "string") runModel(l);
        else if (l.type === "model_cancel" && typeof l["id"] === "string") modelCalls.get(l["id"])?.abort();
        else if (l.type === "decide" && typeof l["id"] === "string" && l["id"].length <= 64 && typeof l["tool"] === "string" && l["tool"].length <= 200) answerDecision(l["id"], l["tool"], l["input"]);
        else if (l.type === "credential" && typeof l["id"] === "string" && /^[a-f0-9]{24}$/.test(l["id"]) && typeof l["host"] === "string" && l["host"].length <= 253) answerCredential(l["id"], l["host"], typeof l["path"] === "string" && l["path"].length <= 1024 ? l["path"] : undefined); // #1704: path when git sent one
        else if (l.type === "toolcall" && typeof l["id"] === "string" && l["id"].length <= 64 && typeof l["name"] === "string" && l["name"].length <= 64) runCall(l["id"], l["name"], l["args"]);
        else if (l.type === "error") {
          const msg = typeof l["message"] === "string" ? l["message"] : "turn failed";
          throw l["code"] === "model_not_found" || l["code"] === "stopped_vault" ? new ProviderTurnError(msg, l["code"])
            : lastUpstream === 429 ? new ProviderTurnError(msg, "provider_limit", undefined, resumeAt) : new Error(msg);
        }
      };
      // D61: each read races the idle limit; a stream with nothing for idleMs is cancelled here (not left to the fetch's abort).
      const idleMs = t.idleMs ?? TURN_IDLE_MS;
      const reader = (r.body as ReadableStream<Uint8Array>).getReader();
      let idle: ReturnType<typeof setTimeout> | undefined;
      const QUIET = Symbol("quiet");
      let ended = false; // the last read came back done: the body is finished, nothing to cancel
      try {
        for (;;) {
          const next = await Promise.race([reader.read(), new Promise<typeof QUIET>((ok) => { idle = setTimeout(() => ok(QUIET), idleMs); })]);
          clearTimeout(idle);
          if (next === QUIET) throw new Error(TURN_QUIET_ERROR);
          if (next.done) { ended = true; break; }
          buf += decoder.decode(next.value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const raw = buf.slice(0, nl); buf = buf.slice(nl + 1);
            if (Buffer.byteLength(raw) > MAX_LINE_BYTES) throw new Error("agent stream line too large");
            if (raw) yield* handle(raw);
          }
          if (Buffer.byteLength(buf) > MAX_LINE_BYTES) throw new Error("agent stream line too large"); // no newline in sight: stop buffering
        }
      } finally {
        clearTimeout(idle);
        // QA on #98: a turn that stops before the stream ends (quiet, an invalid line, an error line, the consumer stopping)
        // cancels the body, so the socket closes now rather than when the fetch is aborted.
        if (!ended) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      if (buf.trim()) yield* handle(buf);
      if (t.localLabel !== undefined && unreachable) throw new ProviderTurnError(`Local model ${t.localLabel} can't be reached`, "local_unreachable"); // the agent may end "normally" on its own error text; no fallback, the turn fails
      if (!sessionValue) throw new Error("turn ended without a session");
      resolveSession({ providerId: t.providerId, value: sessionValue });
    } catch (caught) {
      abort.abort();
      // Commander's 1280/390 check: a container that crashed mid-turn drops the stream ("terminated", or no session line). If the
      // container is no longer running, that is container_down (the owner gets Restart), not a plain failure. Not after a Stop.
      const e = t.localLabel !== undefined && unreachable && !(caught instanceof ProviderTurnError) && !input.signal?.aborted ? new ProviderTurnError(`Local model ${t.localLabel} can't be reached`, "local_unreachable")
        : caught instanceof ProviderTurnError || input.signal?.aborted ? caught : await containerGone(t, input.agentId) ? new ProviderTurnError("the agent container stopped during the turn", "container_down") : caught;
      rejectSession(e);
      throw e;
    } finally {
      input.signal?.removeEventListener("abort", onStop);
      abort.abort(); // ended early (return) or done: never leave the request open
      rejectSession(new Error("turn ended without a session")); // no effect after a resolve
    }
  }
  return Object.assign(events(), { session });
}
