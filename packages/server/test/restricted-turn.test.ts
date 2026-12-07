// C3/C4: the router's restricted turn. A conversation the `restricted` hook names runs with a fresh session that is never kept,
// the fixed minimal note (no memory block, roster or images), no web or browser, and only the platform tools the hook allows. A
// provider whose image can't run it refuses, and the batch is not retried and not run as a normal turn.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { RESTRICTED_NOTE } from "../src/domain/turns.js";

const j = (r: Response) => r.json() as Promise<any>;
let dir = ""; let srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-rt-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

async function boot(guest = false) {
  const state = { on: true, refused: [] as string[], tools: ["still_working"] as string[] };
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, restricted: (cid) => (state.on && cid === "dm-echo" ? { tools: guest ? [] : state.tools, refused: (r) => state.refused.push(r), ...(guest ? { tainted: true, gateless: true } : {}) } : undefined) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const cookie = ((await ctl("POST", "/api/test/login", { as: "owner" })).headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const say = async (text: string) => { expect((await fetch(`${srv!.url}/api/conversations/dm-echo/messages`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ text, clientMessageId: text.replace(/[^a-z0-9]/gi, "") }) })).status).toBeLessThan(300); await srv!.idle(); };
  const turns = async () => (await j(await ctl("GET", "/api/test/turns"))).turns as any[];
  const messages = async () => (await j(await fetch(`${srv!.url}/api/conversations/dm-echo/messages`, { headers: { cookie } }))).messages as any[];
  const patch = (body: unknown) => fetch(`${srv!.url}/api/agents/echo`, { method: "PATCH", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify(body) });
  return { state, ctl, say, turns, messages, patch };
}

describe("the router's restricted turn", () => {
  it("runs fresh and bare: the fixed note, restricted, no web, no resumed session, no notes, and it never saves a session", async () => {
    const b = await boot();
    expect((await b.patch({ web: true, profile: { role: "Support lead", description: "DESC-MARKER", instructions: "INSTR-MARKER", skills: "SKILL-MARKER", startingMemory: "MEM-MARKER" }, org: { team: "TEAM-MARKER", responsibilities: "RESP-MARKER" } })).status).toBe(200);
    // An ordinary turn first: it makes a session, saves a note and has web on.
    b.state.on = false;
    await b.ctl("POST", "/api/test/script", { replies: [{ text: "noted", tools: [{ name: "remember", args: { text: "PINEAPPLE-NOTE" } }] }] });
    await b.say("ordinary");
    const first = (await b.turns())[0];
    expect(first.web).toBe(true);
    for (const m of ["DESC-MARKER", "INSTR-MARKER", "SKILL-MARKER", "MEM-MARKER", "TEAM-MARKER", "RESP-MARKER"]) expect(first.system, m).toContain(m); // a normal turn has them
    // Now the same conversation, restricted: nothing of that carries over.
    b.state.on = true;
    await b.say("first"); await b.say("second");
    const t = await b.turns();
    for (const x of t.slice(1)) {
      expect(x.restricted).toBe(true);
      expect(x.sessionIn).toBeNull();
      expect(x.web).toBe(false);
      expect(x.browser).toBe(false);
      expect(x.images).toBe(0);
      expect(x.prompt.startsWith(RESTRICTED_NOTE)).toBe(true);
      expect(x.prompt).not.toContain("PINEAPPLE-NOTE");
      // Lead and QA: role, description, instructions and skills are shared on purpose (the share screen says so). Starting memory,
      // team and responsibilities never are, and neither is the org text. RESTRICTED_NOTE rides in the prompt (checked above).
      for (const m of ["DESC-MARKER", "INSTR-MARKER", "SKILL-MARKER", "Support lead"]) expect(x.system, m).toContain(m);
      for (const m of ["MEM-MARKER", "TEAM-MARKER", "RESP-MARKER"]) expect(x.system, m).not.toContain(m);
    }
    expect(t[2].prompt).not.toContain("first"); // the earlier message is not carried over
    // The restricted turns saved no session: the next ordinary turn resumes the ordinary one.
    b.state.on = false;
    await b.say("third");
    const after = (await b.turns())[3];
    expect(after.restricted).toBe(false);
    expect(after.sessionIn).toBe(first.sessionOut);
  });
  it("an agent with an empty profile still gets its name", async () => {
    const b = await boot();
    expect((await b.patch({ profile: { role: "", description: "", instructions: "", skills: "", startingMemory: "" } })).status).toBe(200);
    await b.say("hi");
    expect((await b.turns())[0].system).toBe('You are "echo".');
  });
  it("an agent whose profile is only starting memory gets its name and nothing from the memory", async () => {
    const b = await boot();
    expect((await b.patch({ profile: { role: "", description: "", instructions: "", skills: "", startingMemory: "ONLY-MEM-MARKER" } })).status).toBe(200);
    await b.say("hi");
    expect((await b.turns())[0].system).toBe('You are "echo".');
  });
  it("an ordinary conversation is untouched: no flag, and it keeps its own session", async () => {
    const b = await boot(); b.state.on = false;
    await b.say("one"); await b.say("two");
    const t = await b.turns();
    expect(t.map((x) => x.restricted)).toEqual([false, false]);
    expect(t[1].sessionIn).not.toBeNull();
  });
  it("only the allowed platform tools run; any other is refused, and a built-in's name is refused by decide", async () => {
    const b = await boot();
    await b.ctl("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: "still_working", args: { minutes: 30 } }, { name: "remind_me", args: { when: "1h", what: "x" } }, { name: "post", args: { text: "hi" } }] }] });
    await b.say("hello");
    const t = (await b.turns())[0];
    const by = Object.fromEntries(t.toolResults.map((r: any) => [r.name, r.ok]));
    expect(by["still_working"]).toBe(true);
    expect(by["remind_me"]).toBe(false);
    expect(by["post"]).toBe(false);
  });
  it("a provider that can't run it: refused once, not retried, not run as a normal turn, and the batch is handled", async () => {
    const b = await boot();
    await b.ctl("POST", "/api/test/script", { replies: [{ fail: "restricted_unsupported" }] });
    await b.say("hello");
    await srv!.idle();
    expect(b.state.refused).toHaveLength(1);
    expect(await b.turns()).toHaveLength(1);
    expect((await b.messages()).filter((m) => m.senderRole === "agent")).toHaveLength(0);
    await b.say("again"); // the earlier batch is already handled, so it isn't delivered again
    const t = await b.turns();
    expect(t).toHaveLength(2);
    expect(t[1].prompt).not.toContain("hello");
  });
  it("C4 guest turn: tainted from the start, no platform tool runs, a plain provider turn (not told restricted), no session kept, replies stored tainted", async () => {
    const b = await boot(true);
    await b.ctl("POST", "/api/test/script", { replies: [{ text: "done", tools: [
      { name: "still_working", args: { minutes: 30 } }, { name: "remember", args: { text: "GUEST-NOTE" } }, { name: "read_room", args: { conversationId: "dm-echo" } },
      { name: "post", args: { text: "hi" } }, { name: "vault_use", args: { service: "x" } }] }] });
    await b.say("hello from the guest side");
    await srv!.idle();
    const t = (await b.turns())[0];
    expect(t.restricted).toBe(false); // gateless: the provider is not asked for a gate it cannot prove (and so cannot refuse)
    expect(t.sessionIn).toBeNull();
    expect(t.web).toBe(false); expect(t.browser).toBe(false); expect(t.images).toBe(0);
    expect(t.toolResults.length).toBe(5);
    for (const r of t.toolResults) expect(r.ok, r.name).toBe(false); // every platform tool is refused, still_working included
    const reply = (await b.messages()).filter((m) => m.senderRole === "agent");
    expect(reply).toHaveLength(1);
    expect(reply[0].tainted).toBe(true);
    await b.say("again"); // no session was kept
    expect((await b.turns())[1].sessionIn).toBeNull();
  });
});
