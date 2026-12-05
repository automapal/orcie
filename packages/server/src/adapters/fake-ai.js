/** Scripted fake: echoes what the owner said as "echo: <text>". */
export class FakeAi {
    prompts = [];
    async reply(prompt) {
        this.prompts.push(prompt);
        return `echo: ${prompt}`;
    }
}
