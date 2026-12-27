import { RESTRICTED_UNSUPPORTED } from "../domain/turns.js";
import { ProviderTurnError, type AiProvider, type CodeHostAnswer, type ConnectorTools, type DecideTool, type LoginState, type SessionRef, type ToolHandler, type TurnEvent } from "../ports.js";

/** The text of the last "#<seq> <author>: <text>" line of a turn prompt (indented continuation lines belong to it), else the prompt. */
export function lastMessageText(prompt: string): string {
  // A tag may start with a kind, `agent:x` or `person:remote "…"` (#223), so one leading `word:` is part of the tag.
  const ms = [...prompt.matchAll(/^#\d+ (?:[a-z]+:)?[^:\n]*: ([\s\S]*?)(?=\n#\d+ (?:[a-z]+:)?[^:\n]*: |$)/gm)];
  const last = ms[ms.length - 1];
  return last ? last[1]!.replace(/\n {4}\| /g, "\n") : prompt;
}

/**
 * The default reply. Echoing an echo answers NO_REPLY: "echo: ..." at the start of a post asks the agent named echo, so two
 * echoing agents in a room (a new fake agent + echo) would wake each other with no end and flood the database (#401).
 */
export const defaultEcho = (text: string): string => /^\s*echo\s*:/i.test(text) ? "NO_REPLY" : `echo: ${text}`;

/** A scripted reply: plain text, or text plus tool calls made during the turn (test control surface only). */
/**
 * A scripted call with `hold: true` runs as the provider's own tool (like the CLI's Bash): it shows in the stream as running
 * until POST /api/test/release, then ends ok. It does not reach the platform's tool handler.
 */
export type ScriptedUsage = { readonly inputTokens?: number; readonly cacheWriteTokens?: number; readonly cacheReadTokens?: number; readonly outputTokens?: number; readonly estimated?: boolean };
export type ScriptedReply = string | { blocks: readonly string[] } | { text?: string; tools?: Array<{ name: string; args: Record<string, unknown>; hold?: true; end?: "ok" | "refused" | "error"; input?: string; output?: string; exitCode?: number; signal?: string; errorSummary?: string }>; usage?: ScriptedUsage | null; /** #454: the model the CLI says ran, and its per-model split. */ ran?: string; models?: ReadonlyArray<{ model: string } & ScriptedUsage> }
  /** P0b: the turn fails, with the provider's "model not found" code or as an ordinary (transient) failure. */
  | { fail: "model_not_found" | "transient" | "stopped_vault" | "restricted_unsupported" | "container_down" | "provider_limit" | "host_folder_shared" | "host_not_claude"; /** #1007: with provider_limit, when the limit resets (ms). */ resumeAt?: number };

/** Scripted provider for CI: no Docker, no token. Replies "echo: <prompt>" and numbers its sessions. */
export class FakeProvider implements AiProvider {
  login: LoginState = "ok";
  /** Turns kept in `turns` (the oldest are dropped): an e2e server runs for the whole suite, and every kept turn holds its
   *  closures, which grew the heap ~41 MB an hour under the stub load (#153 soak). Read the newest by `seq`, not by index. */
  static readonly MAX_TURNS = 200;
  /** Turns started since construction or reset(), dropped ones included; each turn's `seq` is its 1-based number in that count. */
  turnCount = 0;
  readonly turns: Array<{ seq: number; agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; system?: string; web?: boolean; browser?: boolean; restricted?: boolean; relaxed?: boolean; skills?: readonly string[]; connectorTools?: ConnectorTools; images?: readonly unknown[]; sessionOut: string; onToolCall?: ToolHandler; toolResults: Array<{ name: string; ok: boolean; out: string }> }> = [];
  /** Test control surface (served over HTTP only with the test flag): scripted replies and a gate for the next turn. */
  /** Replies in order; one with `forAgent` is taken only by that agent's turn (e2e: a stray turn of another agent must not eat it). */
  private scripted: Array<{ reply: ScriptedReply; forAgent?: string }> = [];
  private gate: { promise: Promise<void>; open: () => void } | undefined;
  private waiting: { promise: Promise<void>; open: () => void } | undefined;
  private n = 0;
  script(replies: readonly ScriptedReply[], forAgent?: string) { this.scripted.push(...replies.map((reply) => (forAgent === undefined ? { reply } : { reply, forAgent }))); }
  private takeFor(agentId: string): ScriptedReply | undefined {
    const i = this.scripted.findIndex((e) => e.forAgent === undefined || e.forAgent === agentId);
    return i < 0 ? undefined : this.scripted.splice(i, 1)[0]!.reply;
  }
  blockNext() {
    if (this.gate) return;
    let open!: () => void;
    this.gate = { promise: new Promise<void>((r) => (open = r)), open };
  }
  private holds: Array<() => void> = [];
  release() { this.gate?.open(); this.waiting?.open(); this.waiting = undefined; for (const h of this.holds.splice(0)) h(); }
  reset() { this.turns.length = 0; this.turnCount = 0; this.scripted = []; this.release(); this.login = "ok"; }
  /** What a scripted "model not found" moves an agent to (P0b). */
  readonly defaultModel = "fake-default";
  /** The models the "account" offers (per-account model list); undefined: unknown. */
  account: readonly string[] | undefined;
  async accountModels() { return this.account; }
  constructor(readonly id = "fake") {}
  async signIn() { this.login = "ok"; }
  async checkLogin() { return this.login; }
  runTurn(input: { agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; onToolCall?: ToolHandler; signal?: AbortSignal; system?: string; web?: boolean; browser?: boolean; restricted?: boolean; relaxed?: boolean; connectorTools?: ConnectorTools; decide?: DecideTool; codeHost?: (host: string, path?: string) => CodeHostAnswer }) {
    const session: SessionRef = input.sessionRef ?? { providerId: this.id, value: `fake-session-${++this.n}` };
    const toolResults: Array<{ name: string; ok: boolean; out: string }> = [];
    this.turns.push({ ...input, seq: ++this.turnCount, sessionOut: session.value, toolResults });
    if (this.turns.length > FakeProvider.MAX_TURNS) this.turns.splice(0, this.turns.length - FakeProvider.MAX_TURNS);
    const gate = this.gate;
    this.gate = undefined; // only the next turn waits
    if (gate) this.waiting = gate;
    // An ungated turn takes its script now; a gated one when the gate opens, so a test can script a turn that started before it
    // could (a retry that starts during start-up, G4). `self`, since reset() replaces the queue.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    const early = gate ? undefined : this.takeFor(input.agentId);
    const plan = (next: ScriptedReply | undefined) => {
      const fail = typeof next === "object" && "fail" in next ? next.fail : undefined;
      const reply = typeof next === "string" ? next : (next && "text" in next ? next.text : undefined) ?? defaultEcho(lastMessageText(input.prompt));
      const calls = typeof next === "object" && next !== null && "tools" in next && Array.isArray(next.tools) ? next.tools : [];
      // `blocks`: one text event per block, like a provider that narrates between its steps.
      const blocks = typeof next === "object" && next !== null && "blocks" in next ? next.blocks : [reply];
      const u = typeof next === "object" && next !== null && "usage" in next ? next.usage : undefined;
      const ran = typeof next === "object" && next !== null && "ran" in next ? next.ran : undefined;
      const split = typeof next === "object" && next !== null && "models" in next ? next.models : undefined;
      const events: TurnEvent[] = [
        ...(ran ? [{ type: "ran" as const, model: ran }] : []),
        ...blocks.map((text) => ({ type: "text" as const, text })),
        ...(u === null ? [] : [{ type: "usage" as const, inputTokens: u?.inputTokens ?? input.prompt.length, cacheWriteTokens: u?.cacheWriteTokens ?? 0, cacheReadTokens: u?.cacheReadTokens ?? 0, outputTokens: u?.outputTokens ?? input.prompt.length + 6, ...(u?.estimated === true ? { estimated: true } : {}) }]),
        ...(split ? [{ type: "models" as const, models: split.map((m) => ({ model: m.model, inputTokens: m.inputTokens ?? 0, cacheWriteTokens: m.cacheWriteTokens ?? 0, cacheReadTokens: m.cacheReadTokens ?? 0, outputTokens: m.outputTokens ?? 0 })) }] : []),
      ];
      const resumeAt = typeof next === "object" && next !== null && "resumeAt" in next ? next.resumeAt : undefined;
      return { fail, calls, events, resumeAt };
    };
    const holds = this.holds;
    return {
      session: Promise.resolve(session),
      async *[Symbol.asyncIterator]() {
        if (gate) await gate.promise;
        const { fail, calls, events, resumeAt } = plan(gate ? self.takeFor(input.agentId) : early);
        if (fail === "model_not_found") throw new ProviderTurnError("the provider reports that this model doesn't exist", "model_not_found");
        if (fail === "stopped_vault") throw new ProviderTurnError("stopped: another turn signed in with a password", "stopped_vault");
        if (fail === "container_down") throw new ProviderTurnError("agent container is not running", "container_down");
        if (fail === "provider_limit") throw new ProviderTurnError("the provider answered 429", "provider_limit", undefined, resumeAt);
        if (fail === "host_folder_shared" || fail === "host_not_claude") throw new ProviderTurnError("scripted host session refusal", fail);
        if (fail === "restricted_unsupported") throw new Error(RESTRICTED_UNSUPPORTED);
        if (fail === "transient") throw new Error("the provider is overloaded (scripted transient failure)");
        // Scripted tool calls go through the same handler a real provider would use, so the platform's checks apply.
        for (const c of calls) {
          // A scripted web read (agent-browser B1): reported like the CLI's own WebSearch or WebFetch, with the host only.
          if (c.name === "WebSearch" || c.name === "WebFetch" || c.name.startsWith("mcp__browser__")) {
            if (input.web !== true) { toolResults.push({ name: c.name, ok: false, out: "web is off for this agent" }); continue; }
            // A scripted browser call (agent-browser B2): refused like the agent service refuses it without the browser on.
            if (c.name.startsWith("mcp__browser__") && input.browser !== true) { toolResults.push({ name: c.name, ok: false, out: "the browser is off for this agent" }); continue; }
            // Asked like the CLI's PreToolUse hook asks (D37): the server may refuse a web call after a vault get.
            const dec = input.decide?.(c.name, c.args);
            if (dec && !dec.allow) { toolResults.push({ name: c.name, ok: false, out: dec.reason ?? "refused by the platform" }); continue; }
            let host: string | undefined;
            try { const u = new URL(String(c.args["url"] ?? "")); if (u.protocol === "https:" || u.protocol === "http:") host = u.hostname; } catch { /* no host */ }
            // D150: a scripted web call may say how it ended and carry its own input/output, to check the router keeps no detail
            // for a web or browser call (untrusted page content).
            const ended = c.end !== undefined || c.output !== undefined || c.errorSummary !== undefined;
            const wid = ended ? `toolu_fake_${toolResults.length + 1}` : undefined;
            yield { type: "tool" as const, name: c.name, summary: "", ...(host ? { host } : {}), ...(wid ? { id: wid } : {}), ...(c.input !== undefined ? { input: c.input } : {}) };
            if (wid !== undefined) {
              const ok = c.end !== "error" && c.end !== "refused";
              yield { type: "tool_end" as const, id: wid, ok, ...(ok ? {} : { reason: c.end === "refused" ? "refused" as const : "error" as const }), ...(c.output !== undefined ? { output: c.output } : {}), ...(c.errorSummary !== undefined ? { errorSummary: c.errorSummary } : {}) };
            }
            toolResults.push({ name: c.name, ok: true, out: "page read" });
            continue;
          }
          // D66: what git's credential helper does in a container: asks for the code-host credential for a host. The result
          // says only whether one came and its user name, never the token.
          if (c.name === "git_credential") {
            const got = input.codeHost?.(String(c.args["host"] ?? ""), typeof c.args["path"] === "string" ? c.args["path"] : undefined);
            const given = got && "password" in got ? got : undefined;
            toolResults.push({ name: c.name, ok: given !== undefined, out: given ? `credential for ${given.username}` : got && "refused" in got ? `no credential: ${got.refused}${got.entries?.length ? ` (${got.entries.join(", ")})` : ""}` : "no credential" });
            continue;
          }
          // A provider-own call that says how it ended (the agent service's tool_end), e.g. a ToolSearch the CLI refused.
          if (c.end) {
            const id = `toolu_fake_${toolResults.length + 1}`;
            yield { type: "tool" as const, name: c.name, summary: "", id, ...(c.input !== undefined ? { input: c.input } : {}) };
            yield { type: "tool_end" as const, id, ok: c.end === "ok", ...(c.end === "ok" ? {} : { reason: c.end }), ...(c.output !== undefined ? { output: c.output } : {}),
              ...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}), ...(c.signal !== undefined ? { signal: c.signal } : {}), ...(c.errorSummary !== undefined ? { errorSummary: c.errorSummary } : {}) };
            toolResults.push({ name: c.name, ok: c.end === "ok", out: c.end });
            continue;
          }
          // The provider's own tools (capitalised, like the CLI's Bash or Write) are decided by the server first, as the hook would.
          if (/^[A-Z]/.test(c.name)) {
            const dec = input.decide?.(c.name, c.args);
            if (dec && !dec.allow) { toolResults.push({ name: c.name, ok: false, out: dec.reason ?? "refused by the platform" }); continue; }
          }
          if (c.hold) {
            yield { type: "tool" as const, name: c.name, summary: "" };
            await new Promise<void>((r) => holds.push(r));
            toolResults.push({ name: c.name, ok: true, out: "held, then released" });
            continue;
          }
          if (!input.onToolCall) { toolResults.push({ name: c.name, ok: false, out: "no tools in this turn" }); continue; }
          try { toolResults.push({ name: c.name, ok: true, out: String(await input.onToolCall(c.name, c.args)) }); }
          catch (e) { toolResults.push({ name: c.name, ok: false, out: e instanceof Error ? e.message : "error" }); }
        }
        yield* events;
      },
    };
  }
}
