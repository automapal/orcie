import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// D129 rule 4 (QA on cc68d3ec and 3592967a): a Codex turn with a browser is tainted from the sidecar's own tools/call counter, not
// only from the runtime's events. Read at the start (baseline), before each platform tool call (a) and at the end; fail closed (b);
// the counter is shared by the agent's parallel turns (c).

let dir = ""; let srv: RunningServer | undefined; let openaiP: FakeProvider | undefined; let claudeP: FakeProvider | undefined;
afterEach(async () => { openaiP?.release(); claudeP?.release(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

const UNTRUSTED = "not available while handling untrusted input";

/** `answer` is what each read of the counter gets, in order (a function: called with the read's number, from 0). */
async function boot(answer: (i: number) => Promise<unknown> | unknown, providerId = "openai") {
  dir = mkdtempSync(join(tmpdir(), "orcie-d129-"));
  const providers = createProviderRegistry();
  const claude = (claudeP = new FakeProvider("claude")), openai = (openaiP = new FakeProvider("openai"));
  providers.register(claude); providers.register(openai);
  const runtime = new FakeRuntime();
  const credentials = openFileCredentials(dir, "default");
  for (const p of ["claude", "openai"]) credentials.put("provider", p, "test-login-not-a-secret");
  const reads: string[] = [];
  const r = runtime as unknown as { startBrowser: () => Promise<void>; browserControl: (id: string, c: { cmd: string }) => Promise<unknown> };
  r.startBrowser = async () => {};
  r.browserControl = async (_id, c) => { if (c.cmd !== "calls") return { held: false }; reads.push(c.cmd); return answer(reads.length - 1); };
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", images: { openai: "orcie-codex:1" }, dataDir: dir, browser: { image: "orcie-browser:1", seccompProfile: join(dir, "seccomp.json") } });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", browserAvailable: true });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const hire = await call("POST", "/api/agents", { name: "Cody", providerId, model: providerId === "openai" ? "gpt-6-luna" : "opus", browser: true, web: true });
  expect(hire.status).toBeLessThan(300);
  const cody = await hire.json() as { id: string; dmId: string };
  let n = 0;
  const say = async (text: string) => { const res = await call("POST", `/api/conversations/${cody.dmId}/messages`, { text, clientMessageId: `m${++n}` }); expect(res.status).toBeLessThan(300); };
  const provider = providerId === "openai" ? openai : claude;
  const lastResults = () => provider.turns.at(-1)!.toolResults as Array<{ name: string; ok: boolean; out: string }>;
  const turnTainted = async () => {
    const msgs = ((await (await call("GET", `/api/conversations/${cody.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; tainted?: boolean }> }).messages;
    return msgs.filter((m) => m.senderRole === "agent").at(-1)?.tainted === true;
  };
  return { provider, say, reads, lastResults, turnTainted, call, cody };
}
const REMEMBER = [{ text: "ok", tools: [{ name: "remember", args: { text: "a note" } }] }];

describe("D129 rule 4: the sidecar's browser call counter taints a Codex turn", () => {
  it("a counter that stays at the baseline leaves the turn clean, calls made before the turn started included (already 7): the gated tool runs, the reply is not tainted", async () => {
    const b = await boot(() => ({ calls: 7 }));
    b.provider.script(REMEMBER);
    await b.say("hi"); await srv!.idle();
    expect(b.provider.turns.at(-1)!.browser).toBe(true);
    expect(b.lastResults()[0]).toMatchObject({ ok: true });
    expect(await b.turnTainted()).toBe(false);
    expect(b.reads.length).toBe(3); // the baseline, before the call, at the end
  });

  it("(a) a browser call no event reported, made before a gated tool, taints the turn before that tool is decided (mutation: read only at turn end)", async () => {
    const b = await boot((i) => ({ calls: i === 0 ? 3 : 4 }));
    b.provider.script(REMEMBER);
    await b.say("hi"); await srv!.idle();
    expect(b.lastResults()[0]).toMatchObject({ ok: false, out: UNTRUSTED });
    expect(await b.turnTainted()).toBe(true);
  });

  it("a browser call after the last tool still taints the reply (the read at turn end)", async () => {
    const b = await boot((i) => ({ calls: i < 2 ? 3 : 4 }));
    b.provider.script(REMEMBER);
    await b.say("hi"); await srv!.idle();
    expect(b.lastResults()[0]).toMatchObject({ ok: true });
    expect(await b.turnTainted()).toBe(true);
  });

  it("(b) fail closed: a read that throws, answers nothing, a non-number, a fraction, a negative, or a lower count taints (mutation: a failed read counts as the baseline)", async () => {
    const bad: Array<(i: number) => unknown> = [
      (i) => (i === 0 ? { calls: 2 } : Promise.reject(new Error("docker exec failed"))),
      (i) => (i === 0 ? { calls: 2 } : undefined),
      (i) => (i === 0 ? { calls: 2 } : { calls: "2" }),
      (i) => (i === 0 ? { calls: 2 } : { calls: 2.5 }),
      (i) => (i === 0 ? { calls: 2 } : { calls: -1 }),
      (i) => (i === 0 ? { calls: 2 } : { calls: 0 }), // a restarted sidecar
    ];
    for (const answer of bad) {
      const b = await boot(answer);
      b.provider.script(REMEMBER);
      await b.say("hi"); await srv!.idle();
      expect(b.lastResults()[0], String(answer)).toMatchObject({ ok: false, out: UNTRUSTED });
      expect(await b.turnTainted()).toBe(true);
      openaiP?.release(); claudeP?.release(); await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); dir = "";
    }
  });

  it("(b, QA on 3592967a) no baseline at turn start taints the turn from the start (mutation: skip the taint when the first read fails)", async () => {
    // Every read fails: with no baseline, a later failed read would otherwise "equal" it.
    const b = await boot(() => Promise.reject(new Error("sidecar not answering")));
    b.provider.script(REMEMBER);
    await b.say("hi"); await srv!.idle();
    expect(b.lastResults()[0]).toMatchObject({ ok: false, out: UNTRUSTED });
    expect(await b.turnTainted()).toBe(true);
  });

  it("(b) a read slower than the limit taints", { timeout: 15_000 }, async () => {
    const b = await boot((i) => (i === 0 ? { calls: 1 } : new Promise((r) => setTimeout(() => r({ calls: 1 }), 6000))));
    b.provider.script(REMEMBER);
    await b.say("hi"); await srv!.idle();
    expect(b.lastResults()[0]).toMatchObject({ ok: false, out: UNTRUSTED });
  });

  it("(c) one counter, parallel turns: a call during two turns in flight taints both, whichever made it (mutation: a counter per turn)", async () => {
    const counter = { n: 3 };
    const b = await boot(() => ({ calls: counter.n }));
    const room = (await (await b.call("POST", "/api/rooms", { title: "Ops", agentIds: [b.cody.id] })).json()) as { id: string };
    const post = async (cid: string, text: string, id: string) => expect((await b.call("POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: id })).status).toBeLessThan(300);
    const tainted = async (cid: string) => ((await (await b.call("GET", `/api/conversations/${cid}/messages`)).json()) as { messages: Array<{ senderRole: string; tainted?: boolean }> }).messages.filter((m) => m.senderRole === "agent").at(-1)?.tainted === true;
    // Both turns hold on a provider-own tool, so both are in flight with the baseline 3.
    b.provider.script([{ text: "dm done", tools: [{ name: "Bash", args: {}, hold: true }] }, { text: "room done", tools: [{ name: "Bash", args: {}, hold: true }] }]);
    await post(b.cody.dmId, "work in the DM", "d1");
    await post(room.id, "@Cody work in the room", "r1");
    for (let i = 0; i < 200 && b.provider.turns.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(b.provider.turns.length).toBe(2);
    counter.n = 4; // one browser call, from either turn; no event says which
    b.provider.release(); await srv!.idle();
    expect(await tainted(b.cody.dmId)).toBe(true);
    expect(await tainted(room.id)).toBe(true);
  });

  it("a Claude agent's turns are not read (Claude Code's hook reports its browser calls)", async () => {
    const b = await boot(() => ({ calls: 1 }), "claude");
    await b.say("hi"); await srv!.idle();
    expect(b.reads).toEqual([]);
  });
});
