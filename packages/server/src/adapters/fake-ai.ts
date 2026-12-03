import type { AiAdapter } from "../ports.js";

/** Scripted fake: echoes what the owner said as "echo: <text>". */
export class FakeAi implements AiAdapter {
  readonly prompts: string[] = [];
  async reply(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    return `echo: ${prompt}`;
  }
}
