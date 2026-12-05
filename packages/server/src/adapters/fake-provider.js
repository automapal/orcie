import { ProviderTurnError } from "../ports.js";
/** The text of the last "#<seq> <author>: <text>" line of a turn prompt (indented continuation lines belong to it), else the prompt. */
export function lastMessageText(prompt) {
    const ms = [...prompt.matchAll(/^#\d+ [^:\n]*: ([\s\S]*?)(?=\n#\d+ [^:\n]*: |$)/gm)];
    const last = ms[ms.length - 1];
    return last ? last[1].replace(/\n {4}\| /g, "\n") : prompt;
}
/** Scripted provider for CI: no Docker, no token. Replies "echo: <prompt>" and numbers its sessions. */
export class FakeProvider {
    id;
    login = "ok";
    turns = [];
    /** Test control surface (served over HTTP only with the test flag): scripted replies and a gate for the next turn. */
    scripted = [];
    gate;
    waiting;
    n = 0;
    script(replies) { this.scripted.push(...replies); }
    blockNext() {
        if (this.gate)
            return;
        let open;
        this.gate = { promise: new Promise((r) => (open = r)), open };
    }
    holds = [];
    release() { this.gate?.open(); this.waiting?.open(); this.waiting = undefined; for (const h of this.holds.splice(0))
        h(); }
    reset() { this.turns.length = 0; this.scripted = []; this.release(); this.login = "ok"; }
    /** What a scripted "model not found" moves an agent to (P0b). */
    defaultModel = "fake-default";
    constructor(id = "fake") {
        this.id = id;
    }
    async signIn() { this.login = "ok"; }
    async checkLogin() { return this.login; }
    runTurn(input) {
        const session = input.sessionRef ?? { providerId: this.id, value: `fake-session-${++this.n}` };
        const toolResults = [];
        this.turns.push({ ...input, sessionOut: session.value, toolResults });
        const gate = this.gate;
        this.gate = undefined; // only the next turn waits
        if (gate)
            this.waiting = gate;
        // An ungated turn takes its script now; a gated one when the gate opens, so a test can script a turn that started before it
        // could (a retry that starts during start-up, G4). `self`, since reset() replaces the queue.
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self = this;
        const early = gate ? undefined : this.scripted.shift();
        const plan = (next) => {
            const fail = typeof next === "object" && "fail" in next ? next.fail : undefined;
            const reply = typeof next === "string" ? next : (next && "text" in next ? next.text : undefined) ?? `echo: ${lastMessageText(input.prompt)}`;
            const calls = typeof next === "object" && "tools" in next ? next.tools : [];
            const events = [
                { type: "text", text: reply },
                { type: "usage", inputTokens: input.prompt.length, outputTokens: input.prompt.length + 6 },
            ];
            return { fail, calls, events };
        };
        const holds = this.holds;
        return {
            session: Promise.resolve(session),
            async *[Symbol.asyncIterator]() {
                if (gate)
                    await gate.promise;
                const { fail, calls, events } = plan(gate ? self.scripted.shift() : early);
                if (fail === "model_not_found")
                    throw new ProviderTurnError("the provider reports that this model doesn't exist", "model_not_found");
                if (fail === "transient")
                    throw new Error("the provider is overloaded (scripted transient failure)");
                // Scripted tool calls go through the same handler a real provider would use, so the platform's checks apply.
                for (const c of calls) {
                    // A scripted web read (agent-browser B1): reported like the CLI's own WebSearch or WebFetch, with the host only.
                    if (c.name === "WebSearch" || c.name === "WebFetch" || c.name.startsWith("mcp__browser__")) {
                        if (input.web !== true) {
                            toolResults.push({ name: c.name, ok: false, out: "web is off for this agent" });
                            continue;
                        }
                        // A scripted browser call (agent-browser B2): refused like the agent service refuses it without the browser on.
                        if (c.name.startsWith("mcp__browser__") && input.browser !== true) {
                            toolResults.push({ name: c.name, ok: false, out: "the browser is off for this agent" });
                            continue;
                        }
                        let host;
                        try {
                            const u = new URL(String(c.args["url"] ?? ""));
                            if (u.protocol === "https:" || u.protocol === "http:")
                                host = u.hostname;
                        }
                        catch { /* no host */ }
                        yield { type: "tool", name: c.name, summary: "", ...(host ? { host } : {}) };
                        toolResults.push({ name: c.name, ok: true, out: "page read" });
                        continue;
                    }
                    // A provider-own call that says how it ended (the agent service's tool_end), e.g. a ToolSearch the CLI refused.
                    if (c.end) {
                        const id = `toolu_fake_${toolResults.length + 1}`;
                        yield { type: "tool", name: c.name, summary: "", id };
                        yield { type: "tool_end", id, ok: c.end === "ok", ...(c.end === "ok" ? {} : { reason: c.end }) };
                        toolResults.push({ name: c.name, ok: c.end === "ok", out: c.end });
                        continue;
                    }
                    if (c.hold) {
                        yield { type: "tool", name: c.name, summary: "" };
                        await new Promise((r) => holds.push(r));
                        toolResults.push({ name: c.name, ok: true, out: "held, then released" });
                        continue;
                    }
                    if (!input.onToolCall) {
                        toolResults.push({ name: c.name, ok: false, out: "no tools in this turn" });
                        continue;
                    }
                    try {
                        toolResults.push({ name: c.name, ok: true, out: String(await input.onToolCall(c.name, c.args)) });
                    }
                    catch (e) {
                        toolResults.push({ name: c.name, ok: false, out: e instanceof Error ? e.message : "error" });
                    }
                }
                yield* events;
            },
        };
    }
}
