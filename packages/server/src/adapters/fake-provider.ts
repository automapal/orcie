import type { AiProvider, LoginState, SessionRef, ToolHandler, TurnEvent } from "../ports.js";

/** The text of the last "#<seq> <author>: <text>" line of a turn prompt (indented continuation lines belong to it), else the prompt. */
export function lastMessageText(prompt: string): string {
  const ms = [...prompt.matchAll(/^#\d+ [^:\n]*: ([\s\S]*?)(?=\n#\d+ [^:\n]*: |$)/gm)];
  const last = ms[ms.length - 1];
  return last ? last[1]!.replace(/\n {4}\| /g, "\n") : prompt;
}

/** Scripted provider for CI: no Docker, no token. Replies "echo: <prompt>" and numbers its sessions. */
export class FakeProvider implements AiProvider {
  login: LoginState = "ok";
  readonly turns: Array<{ agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; sessionOut: string; onToolCall?: ToolHandler }> = [];
  /** Test control surface (served over HTTP only with the test flag): scripted replies and a gate for the next turn. */
  private scripted: string[] = [];
  private gate: { promise: Promise<void>; open: () => void } | undefined;
  private waiting: { promise: Promise<void>; open: () => void } | undefined;
  private n = 0;
  script(replies: readonly string[]) { this.scripted.push(...replies); }
  blockNext() {
    if (this.gate) return;
    let open!: () => void;
    this.gate = { promise: new Promise<void>((r) => (open = r)), open };
  }
  release() { this.gate?.open(); this.waiting?.open(); this.waiting = undefined; }
  reset() { this.turns.length = 0; this.scripted = []; this.release(); }
  constructor(readonly id = "fake") {}
  async signIn() { this.login = "ok"; }
  async checkLogin() { return this.login; }
  runTurn(input: { agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; onToolCall?: ToolHandler }) {
    const session: SessionRef = input.sessionRef ?? { providerId: this.id, value: `fake-session-${++this.n}` };
    this.turns.push({ ...input, sessionOut: session.value });
    const reply = this.scripted.shift() ?? `echo: ${lastMessageText(input.prompt)}`;
    const gate = this.gate;
    this.gate = undefined; // only the next turn waits
    if (gate) this.waiting = gate;
    const events: TurnEvent[] = [
      { type: "text", text: reply },
      { type: "usage", inputTokens: input.prompt.length, outputTokens: input.prompt.length + 6 },
    ];
    return {
      session: Promise.resolve(session),
      async *[Symbol.asyncIterator]() { if (gate) await gate.promise; yield* events; },
    };
  }
}
