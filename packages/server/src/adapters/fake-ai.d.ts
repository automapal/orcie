import type { AiAdapter } from "../ports.js";
/** Scripted fake: echoes what the owner said as "echo: <text>". */
export declare class FakeAi implements AiAdapter {
    readonly prompts: string[];
    reply(prompt: string): Promise<string>;
}
