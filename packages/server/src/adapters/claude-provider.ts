import { spawn } from "node:child_process";
import { safeHost } from "../domain/activity.js";
import { ProviderTurnError, type AiProvider, type ContainerRuntime, type CredentialStore, type LoginState, type SessionRef, type TurnEvent } from "../ports.js";

export const CLAUDE_PROVIDER_ID = "claude";
/** One NDJSON line from a container is at most this long; longer aborts the turn (D32). */
export const MAX_LINE_BYTES = 1024 * 1024;
/** What a session id looks like; anything else from a container is refused (D32). */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/** A pasted token: visible characters only, so it can never break the environment file it is mounted from. */
export const PASTED_TOKEN = /^[\x21-\x7e]{20,2000}$/;
const TOKEN_PATTERN = /sk-ant-[A-Za-z0-9_-]{20,}/;

/** Pulls the long-lived subscription token out of the CLI's sign-in output. */
export const extractToken = (output: string): string | undefined => TOKEN_PATTERN.exec(output)?.[0];

/**
 * Environment for an agent's container: its own platform token and the Claude subscription token, nothing else.
 * Only this provider's token is mounted, so an agent never sees another provider's token (D21, D25).
 */
export function claudeContainerEnv(credentials: CredentialStore, agentToken: string): Record<string, string> {
  const token = credentials.get("provider", CLAUDE_PROVIDER_ID);
  if (!token) throw new Error("claude is not signed in");
  return { AGENT_TOKEN: agentToken, AGENT_PORT: "7000", CLAUDE_CODE_OAUTH_TOKEN: token };
}

type Line = { type: string; [k: string]: unknown };

export interface ClaudeProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  /** The agent's own platform token, which the service in its container checks on every turn. */
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  /** Runs the CLI's interactive sign-in and returns what it printed. Injectable for tests. */
  runSignIn?(): Promise<string>;
  /** Fallback when the sign-in tool's output holds no recognisable token (or the tool is missing): asks the owner to paste it. */
  askToken?(): Promise<string | undefined>;
}

const runCliSignIn = () => new Promise<string>((resolve, reject) => {
  const child = spawn("claude", ["setup-token"], { stdio: ["inherit", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d: Buffer) => { out += d.toString(); process.stdout.write(d); });
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`claude sign-in exited with code ${code}`))));
});

export function createClaudeProvider(opts: ClaudeProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  return {
    id: CLAUDE_PROVIDER_ID,
    async signIn() {
      let found: string | undefined; let failure: unknown;
      try { found = extractToken(await (opts.runSignIn ?? runCliSignIn)()); } catch (e) { failure = e; }
      // The real tool's output format is not guaranteed: if no token was recognised, the owner can paste it (never echoed or logged).
      let token = found;
      if (!token && opts.askToken) {
        const pasted = (await opts.askToken())?.trim();
        if (pasted !== undefined && !PASTED_TOKEN.test(pasted)) throw new Error("that does not look like a token (20 to 2000 visible characters, no spaces)");
        token = pasted;
      }
      if (!token) throw failure instanceof Error ? failure : new Error("sign-in finished but no token was found in its output");
      opts.credentials.put("provider", CLAUDE_PROVIDER_ID, token);
    },
    async checkLogin(): Promise<LoginState> {
      return opts.credentials.get("provider", CLAUDE_PROVIDER_ID) ? "ok" : "missing";
    },
    runTurn(input) {
      let resolveSession!: (s: SessionRef) => void; let rejectSession!: (e: unknown) => void;
      const session = new Promise<SessionRef>((res, rej) => { resolveSession = res; rejectSession = rej; });
      session.catch(() => {}); // the stream's own error is the one the caller sees
      async function* events(): AsyncGenerator<TurnEvent> {
        const abort = new AbortController(); // stops the request when a stream breaks a limit or the caller stops reading
        // Stop: closing the request makes the agent service kill the CLI in the container, even mid-thought with no line coming.
        const onStop = () => abort.abort();
        if (input.signal?.aborted) abort.abort(); else input.signal?.addEventListener("abort", onStop, { once: true });
        try {
          const info = await opts.runtime.inspect(input.agentId);
          if (info.state !== "running" || !info.hostPort) throw new Error("agent container is not running");
          const token = opts.agentToken(input.agentId);
          if (!token) throw new Error("agent has no token");
          const r = await doFetch(`http://127.0.0.1:${info.hostPort}/turn`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            signal: abort.signal,
            body: JSON.stringify({ prompt: input.prompt, model: input.model, ...(input.sessionRef ? { sessionId: input.sessionRef.value } : {}), ...(input.system ? { system: input.system } : {}), web: input.web === true, browser: input.browser === true }),
          });
          if (!r.ok || !r.body) throw new Error(`agent service answered ${r.status}`);
          let sessionValue = input.sessionRef?.value;
          const base = `http://127.0.0.1:${info.hostPort}`;
          const answer = (id: string, body: { ok: boolean; result?: string; error?: string }) =>
            doFetch(`${base}/toolresult`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) }).catch(() => undefined);
          // A tool call runs beside the stream (the CLI waits for the answer while the stream stays open); it is refused unless the caller gave a handler.
          const runCall = (id: string, name: string, args: unknown) => {
            if (!input.onToolCall) { void answer(id, { ok: false, error: "tools are not available" }); return; }
            input.onToolCall(name, args).then((result) => answer(id, { ok: true, result }), (e: unknown) => answer(id, { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : "tool failed" }));
          };
          const decoder = new TextDecoder(); let buf = "";
          const handle = function* (raw: string): Generator<TurnEvent> {
            let l: Line;
            try { l = JSON.parse(raw) as Line; } catch { return; }
            if (l.type === "session") {
              if (typeof l["id"] !== "string" || !SESSION_ID.test(l["id"])) throw new Error("agent service sent an invalid session id");
              sessionValue = l["id"];
            }
            else if (l.type === "text" && typeof l["text"] === "string") yield { type: "text", text: l["text"] };
            else if (l.type === "tool" && typeof l["name"] === "string") {
              const host = safeHost(l["host"]); // re-checked here: the container is not trusted to send only a host
              yield { type: "tool", name: l["name"], summary: typeof l["summary"] === "string" ? l["summary"] : "", ...(host ? { host } : {}) };
            }
            else if (l.type === "usage") yield { type: "usage", inputTokens: Number(l["inputTokens"]) || 0, outputTokens: Number(l["outputTokens"]) || 0 };
            else if (l.type === "toolcall" && typeof l["id"] === "string" && l["id"].length <= 64 && typeof l["name"] === "string" && l["name"].length <= 40) runCall(l["id"], l["name"], l["args"]);
            else if (l.type === "error") {
              const msg = typeof l["message"] === "string" ? l["message"] : "turn failed";
              throw l["code"] === "model_not_found" ? new ProviderTurnError(msg, "model_not_found") : new Error(msg);
            }
          };
          for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
            buf += decoder.decode(chunk, { stream: true });
            let nl: number;
            while ((nl = buf.indexOf("\n")) >= 0) {
              const raw = buf.slice(0, nl); buf = buf.slice(nl + 1);
              if (Buffer.byteLength(raw) > MAX_LINE_BYTES) throw new Error("agent stream line too large");
              if (raw) yield* handle(raw);
            }
            if (Buffer.byteLength(buf) > MAX_LINE_BYTES) throw new Error("agent stream line too large"); // no newline in sight: stop buffering
          }
          if (buf.trim()) yield* handle(buf);
          if (!sessionValue) throw new Error("turn ended without a session");
          resolveSession({ providerId: CLAUDE_PROVIDER_ID, value: sessionValue });
        } catch (e) {
          abort.abort();
          rejectSession(e);
          throw e;
        } finally {
          input.signal?.removeEventListener("abort", onStop);
          abort.abort(); // ended early (return) or done: never leave the request open
          rejectSession(new Error("turn ended without a session")); // no effect after a resolve
        }
      }
      return Object.assign(events(), { session });
    },
  };
}
