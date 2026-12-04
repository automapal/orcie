import type { AiProvider, LoginState, SessionRef, ToolHandler, TurnEvent } from "../ports.js";

/** The text of the last "#<seq> <author>: <text>" line of a turn prompt (indented continuation lines belong to it), else the prompt. */
export function lastMessageText(prompt: string): string {
  const ms = [...prompt.matchAll(/^#\d+ [^:\n]*: ([\s\S]*?)(?=\n#\d+ [^:\n]*: |$)/gm)];
  const last = ms[ms.length - 1];
  return last ? last[1]!.replace(/\n {4}\| /g, "\n") : prompt;
}

/** A scripted reply: plain text, or text plus tool calls made during the turn (test control surface only). */
/**
 * A scripted call with `hold: true` runs as the provider's own tool (like the CLI's Bash): it shows in the stream as running
 * until POST /api/test/release, then ends ok. It does not reach the platform's tool handler.
 */
export type ScriptedReply = string | { text?: string; tools: Array<{ name: string; args: Record<string, unknown>; hold?: true }> };

/** Scripted provider for CI: no Docker, no token. Replies "echo: <prompt>" and numbers its sessions. */
export class FakeProvider implements AiProvider {
  login: LoginState = "ok";
  readonly turns: Array<{ agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; system?: string; sessionOut: string; onToolCall?: ToolHandler; toolResults: Array<{ name: string; ok: boolean; out: string }> }> = [];
  /** Test control surface (served over HTTP only with the test flag): scripted replies and a gate for the next turn. */
  private scripted: ScriptedReply[] = [];
  private gate: { promise: Promise<void>; open: () => void } | undefined;
  private waiting: { promise: Promise<void>; open: () => void } | undefined;
  private n = 0;
  script(replies: readonly ScriptedReply[]) { this.scripted.push(...replies); }
  blockNext() {
    if (this.gate) return;
    let open!: () => void;
    this.gate = { promise: new Promise<void>((r) => (open = r)), open };
  }
  private holds: Array<() => void> = [];
  release() { this.gate?.open(); this.waiting?.open(); this.waiting = undefined; for (const h of this.holds.splice(0)) h(); }
  reset() { this.turns.length = 0; this.scripted = []; this.release(); }
  constructor(readonly id = "fake") {}
  async signIn() { this.login = "ok"; }
  async checkLogin() { return this.login; }
  runTurn(input: { agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; onToolCall?: ToolHandler; signal?: AbortSignal; system?: string; web?: boolean; browser?: boolean }) {
    const session: SessionRef = input.sessionRef ?? { providerId: this.id, value: `fake-session-${++this.n}` };
    const toolResults: Array<{ name: string; ok: boolean; out: string }> = [];
    this.turns.push({ ...input, sessionOut: session.value, toolResults });
    const next = this.scripted.shift();
    const reply = typeof next === "string" ? next : next?.text ?? `echo: ${lastMessageText(input.prompt)}`;
    const calls = typeof next === "object" ? next.tools : [];
    const gate = this.gate;
    this.gate = undefined; // only the next turn waits
    if (gate) this.waiting = gate;
    const events: TurnEvent[] = [
      { type: "text", text: reply },
      { type: "usage", inputTokens: input.prompt.length, outputTokens: input.prompt.length + 6 },
    ];
    const holds = this.holds;
    return {
      session: Promise.resolve(session),
      async *[Symbol.asyncIterator]() {
        if (gate) await gate.promise;
        // Scripted tool calls go through the same handler a real provider would use, so the platform's checks apply.
        for (const c of calls) {
          // A scripted web read (agent-browser B1): reported like the CLI's own WebSearch or WebFetch, with the host only.
          if (c.name === "WebSearch" || c.name === "WebFetch" || c.name.startsWith("mcp__browser__")) {
            if (input.web !== true) { toolResults.push({ name: c.name, ok: false, out: "web is off for this agent" }); continue; }
            // A scripted browser call (agent-browser B2): refused like the agent service refuses it without the browser on.
            if (c.name.startsWith("mcp__browser__") && input.browser !== true) { toolResults.push({ name: c.name, ok: false, out: "the browser is off for this agent" }); continue; }
            let host: string | undefined;
            try { const u = new URL(String(c.args["url"] ?? "")); if (u.protocol === "https:" || u.protocol === "http:") host = u.hostname; } catch { /* no host */ }
            yield { type: "tool" as const, name: c.name, summary: "", ...(host ? { host } : {}) };
            toolResults.push({ name: c.name, ok: true, out: "page read" });
            continue;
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
