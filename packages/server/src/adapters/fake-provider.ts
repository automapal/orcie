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
  readonly turns: Array<{ agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; onToolCall?: ToolHandler }> = [];
  private n = 0;
  constructor(readonly id = "fake") {}
  async signIn() { this.login = "ok"; }
  async checkLogin() { return this.login; }
  runTurn(input: { agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; onToolCall?: ToolHandler }) {
    this.turns.push(input);
    const session: SessionRef = input.sessionRef ?? { providerId: this.id, value: `fake-session-${++this.n}` };
    const events: TurnEvent[] = [
      { type: "text", text: `echo: ${lastMessageText(input.prompt)}` },
      { type: "usage", inputTokens: input.prompt.length, outputTokens: input.prompt.length + 6 },
    ];
    return {
      session: Promise.resolve(session),
      async *[Symbol.asyncIterator]() { yield* events; },
    };
  }
}
