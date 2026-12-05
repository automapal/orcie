import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// G4, scenarios 5 and 38 (spec 02 "a turn interrupted by a restart is retried at most twice from stored state ... the agent is
// told it is a retry", 09 "open turns retried from stored state"). Written test-first: every test is an expected failure until
// G4 lands; drop the PENDING lines in the G4 PR.
//
// Each test starts its own server on a throwaway data folder (like restart.spec part 2) and kills it with SIGKILL while a turn
// is held by the fake provider's gate, so the turn is really in flight. Two test-only inputs this needs from G4:
// - ORCIE_TEST_BLOCK_FIRST_TURN=1 (ORCIE_TEST_LOGIN=1 only): the server starts with the fake provider's gate closed, so a
//   retry that starts during start-up is held (and visible in /api/test/turns) before the test can call /api/test/block.
// - On giving up after two retries: one audit row turn.abandoned (no message text) and one system notice in the conversation
//   where the turn ran, matching /interrupted by a restart/ (G4 plan, lead).
const PENDING = "G4 (retry after restart) is not on main yet";
const GAVE_UP = "turn.abandoned";

const ROOT = path.resolve(__dirname, "../../..");
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

interface Turn { agentId: string; prompt: string; toolResults: Array<{ name: string; ok: boolean; out: string }> }
interface Msg { seq: number; senderId: string; senderRole: string; text: string; tainted?: boolean }

class Client {
  cookie = ""; csrf = "";
  constructor(readonly port: number) {}
  get base() { return `http://127.0.0.1:${this.port}`; }
  async req(method: string, route: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extra };
    if (this.cookie) headers.cookie = this.cookie;
    if (method !== "GET") { headers.origin = this.base; if (this.csrf) headers["x-csrf-token"] = this.csrf; }
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(this.base + route, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(";")[0]).join("; ");
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json, text };
  }
  post(conversationId: string, text: string) {
    return this.req("POST", `/api/conversations/${conversationId}/messages`, { text, clientMessageId: `rt-${Date.now()}-${letters()}` });
  }
  async messages(conversationId: string): Promise<Msg[]> {
    const r = await this.req("GET", `/api/conversations/${conversationId}/messages`);
    expect(r.status).toBe(200);
    return r.json.messages as Msg[];
  }
}

/** One server on its own data folder; start() and kill() keep the folder, so a restart sees the same stored state. */
class Instance {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-retry-"));
  port = 0; logs = ""; proc: ChildProcess | undefined;
  token() { return fs.readFileSync(path.join(this.dir, "service-token"), "utf8").trim(); }
  async start(): Promise<Client> {
    if (!this.port) this.port = await freePort();
    try { fs.rmSync(path.join(this.dir, "service-token")); } catch { /* first start */ }
    const p = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
      cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ORCIE_TEST_LOGIN: "1", ORCIE_TEST_BLOCK_FIRST_TURN: "1", ORCIE_DATA_DIR: this.dir,
        ORCIE_PORT: String(this.port), ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: "qa-retry" },
    });
    this.proc = p;
    p.stdout?.on("data", (d) => { this.logs += d; }); p.stderr?.on("data", (d) => { this.logs += d; });
    p.once("exit", (code, sig) => { this.logs += `\n[server exited: ${code ?? sig}]\n`; });
    await expect.poll(async () => (await fetch(`http://127.0.0.1:${this.port}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
    await expect.poll(() => fs.existsSync(path.join(this.dir, "service-token"))).toBe(true);
    const c = new Client(this.port);
    expect((await c.req("POST", "/api/test/login", { as: "owner" }, this.auth())).status).toBe(200);
    const s = await c.req("GET", "/api/session");
    c.csrf = s.json.csrfToken;
    return c;
  }
  auth() { return { authorization: `Bearer ${this.token()}` }; }
  control(c: Client, method: string, route: string, body?: unknown) { return c.req(method, route, body, this.auth()); }
  async turns(c: Client): Promise<Turn[]> { return (await this.control(c, "GET", "/api/test/turns")).json.turns as Turn[]; }
  async release(c: Client) { expect((await this.control(c, "POST", "/api/test/release")).status).toBe(200); }
  /** An abrupt stop: no shutdown handler runs, the turn is cut where it stands. */
  async kill() {
    const p = this.proc; this.proc = undefined;
    if (!p || p.exitCode !== null) return;
    const gone = new Promise((r) => p.once("exit", r));
    p.kill("SIGKILL");
    await gone;
  }
  async remove() { await this.kill(); fs.rmSync(this.dir, { recursive: true, force: true }); }
}

test.describe("G4: a turn cut by a restart is retried (scenarios 5, 38)", () => {
  test.describe.configure({ mode: "serial", timeout: 180_000 });
  let s: Instance;
  test.beforeEach(() => { s = new Instance(); });
  test.afterEach(async ({}, info) => {
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: s.logs || "(empty)", contentType: "text/plain" });
    await s.remove();
  });

  /** Hires a fake agent and starts a turn in its DM that the gate holds; returns once the turn is running. */
  async function heldTurn(c: Client, text: string) {
    const a = (await c.req("POST", "/api/agents", { name: `Rt${letters()}`, providerId: "fake" })).json as { id: string; dmId: string };
    // Close the gate explicitly (start-up closed it already with ORCIE_TEST_BLOCK_FIRST_TURN; this works without it too).
    expect((await s.control(c, "POST", "/api/test/block")).status).toBe(200);
    expect((await c.post(a.dmId, text)).status).toBe(201);
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 15_000 }).toBe(1);
    return a;
  }
  const replies = (ms: Msg[], agentId: string) => ms.filter((m) => m.senderId === agentId);

  test("S5: killed mid-turn, the owner's message is kept and the turn runs again after the restart, with one reply", async () => {
    test.fail(true, PENDING);
    let c = await s.start();
    const ask = `retry me ${letters()}`;
    const a = await heldTurn(c, ask);
    await s.kill();

    c = await s.start();
    // The retry starts on its own during start-up (no new message) and is held by the closed gate.
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 20_000 }).toBe(1);
    const retry = (await s.turns(c)).find((t) => t.agentId === a.id)!;
    expect(retry.prompt, "the retry is built from the stored message").toContain(ask);
    const owner = (await c.messages(a.dmId)).filter((m) => m.senderRole === "owner");
    expect(owner.map((m) => m.text), "no stored message is lost").toEqual([ask]);
    await s.release(c);
    await expect.poll(async () => replies(await c.messages(a.dmId), a.id).length, { timeout: 15_000 }).toBe(1);
    // Settled: still one reply a moment later, and no further turn started.
    await new Promise((r) => setTimeout(r, 1500));
    expect(replies(await c.messages(a.dmId), a.id)).toHaveLength(1);
    expect((await s.turns(c)).filter((t) => t.agentId === a.id)).toHaveLength(1);
  });

  test("S38: the retried turn tells the agent it is a retry", async () => {
    test.fail(true, PENDING);
    let c = await s.start();
    const a = await heldTurn(c, `tell me it is a retry ${letters()}`);
    const first = (await s.turns(c)).find((t) => t.agentId === a.id)!;
    const retryWords = (p: string) => (p.match(/retry|retried/gi) ?? []).length;
    await s.kill();
    c = await s.start();
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 20_000 }).toBe(1);
    // The platform note may already use the word; the retry adds a note of its own on top of the first attempt's prompt.
    const again = (await s.turns(c)).find((t) => t.agentId === a.id)!.prompt;
    expect(retryWords(again), "the agent is told it is a retry").toBeGreaterThan(retryWords(first.prompt));
    await s.release(c);
  });

  test("S38: at most two retries; then the turn is given up, audited without its text, and the next message gets a normal turn", async () => {
    test.fail(true, PENDING);
    let c = await s.start();
    const ask = `give up after two ${letters()}`;
    const a = await heldTurn(c, ask);
    await s.kill(); // the first attempt
    for (const n of [1, 2]) {
      c = await s.start();
      await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 20_000, message: `retry ${n} starts` }).toBe(1);
      await s.kill(); // cut retry n as well
    }
    c = await s.start();
    await s.release(c);
    // A third retry would start during start-up; give it time, then check none did.
    await new Promise((r) => setTimeout(r, 4000));
    expect((await s.turns(c)).filter((t) => t.agentId === a.id), "no third retry").toHaveLength(0);
    expect((await c.messages(a.dmId)).filter((m) => m.senderRole === "owner").map((m) => m.text), "the message is still stored").toEqual([ask]);
    const rows = ((await c.req("GET", `/api/audit?kind=${GAVE_UP}&limit=50`)).json.entries as Array<{ agentId?: string; detail: string }>).filter((e) => e.agentId === a.id);
    expect(rows, "giving up is audited once").toHaveLength(1);
    expect(rows[0]!.detail, "the audit row never holds the message text").not.toContain(ask);
    // One system notice in the conversation where the turn ran (the plan: "... interrupted by a restart ...").
    const notices = (await c.messages(a.dmId)).filter((m) => m.senderRole === "system" && /interrupted by a restart/i.test(m.text));
    expect(notices, "one notice where the turn ran").toHaveLength(1);
    expect(notices[0]!.text, "the notice never quotes the message").not.toContain(ask);
    // The agent is not stuck: a new message gets a normal turn and a reply.
    const next = `after giving up ${letters()}`;
    expect((await c.post(a.dmId, next)).status).toBe(201);
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id && t.prompt.includes(next)).length, { timeout: 15_000 }).toBe(1);
    await expect.poll(async () => replies(await c.messages(a.dmId), a.id).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  });

  test("taint: a turn that was tainted when it was cut is still tainted on retry (its reply is stored tainted)", async () => {
    test.fail(true, PENDING);
    let c = await s.start();
    const a = (await c.req("POST", "/api/agents", { name: `Rt${letters()}`, providerId: "fake", web: true })).json as { id: string; dmId: string };
    // The first attempt reads the web (taints the rest of the turn), then holds on its own tool, as the CLI's Bash would.
    expect((await s.control(c, "POST", "/api/test/script", { replies: [{ text: "reading", tools: [
      { name: "WebFetch", args: { url: "https://news.example/" } }, { name: "bash", args: { command: "sleep" }, hold: true },
    ] }] })).status).toBe(200);
    await s.release(c); // the hold, not the gate, keeps this turn in flight
    expect((await c.post(a.dmId, `read the news ${letters()}`)).status).toBe(201);
    await expect.poll(async () => (await s.turns(c)).find((t) => t.agentId === a.id)?.toolResults.length ?? 0, { timeout: 15_000 }).toBe(1);
    expect((await s.turns(c)).find((t) => t.agentId === a.id)!.toolResults[0], "the cut attempt really read the web").toMatchObject({ name: "WebFetch", ok: true });
    await s.kill();

    // The retry runs the fake's default reply (its script is read when the turn starts, during start-up). That reply has no web
    // read of its own, so it is stored tainted only if the taint of the cut attempt was kept. A gated tool refused on retry is
    // the unit test's part (G4, #63).
    c = await s.start();
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 20_000 }).toBe(1);
    await s.release(c);
    await expect.poll(async () => replies(await c.messages(a.dmId), a.id).length, { timeout: 15_000 }).toBe(1);
    expect(replies(await c.messages(a.dmId), a.id)[0]!.tainted, "the retried reply is stored tainted").toBe(true);
  });

  test("no duplicates: a post made by the cut attempt is not posted again by the retry, but a later turn's same text still posts", async () => {
    test.fail(true, PENDING);
    let c = await s.start();
    const a = (await c.req("POST", "/api/agents", { name: `Rt${letters()}`, providerId: "fake" })).json as { id: string; dmId: string; name: string };
    const room = (await c.req("POST", "/api/rooms", { title: `retry ${letters()}`, agentIds: [a.id] })).json as { id: string };
    const said = `status update ${letters()}`;
    const postIt = { name: "send_message", args: { conversationId: room.id, text: said } };
    // The first attempt posts to the room, then holds on its own tool; the kill cuts it after the post.
    expect((await s.control(c, "POST", "/api/test/script", { replies: [{ text: "posted", tools: [postIt, { name: "bash", args: { command: "sleep" }, hold: true }] }] })).status).toBe(200);
    await s.release(c);
    expect((await c.post(a.dmId, `post a status ${letters()}`)).status).toBe(201);
    await expect.poll(async () => (await c.messages(room.id)).filter((m) => m.text === said).length, { timeout: 15_000 }).toBe(1);
    await s.kill();

    c = await s.start();
    // The retry makes the same call (same turn, same tool, same arguments): it must not post a second copy.
    expect((await s.control(c, "POST", "/api/test/script", { replies: [{ text: "posted again", tools: [postIt] }] })).status).toBe(200);
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 20_000 }).toBe(1);
    await s.release(c);
    await expect.poll(async () => (await s.turns(c)).find((t) => t.agentId === a.id)?.toolResults.length ?? 0, { timeout: 15_000 }).toBe(1);
    expect((await s.turns(c)).find((t) => t.agentId === a.id)!.toolResults[0]!.name, "the retry really made the same call").toBe("send_message");
    await expect.poll(async () => replies(await c.messages(a.dmId), a.id).length, { timeout: 15_000 }).toBe(1);
    expect((await c.messages(room.id)).filter((m) => m.text === said), "the retry did not post it twice").toHaveLength(1);

    // A real repeat from a later, separate turn is not a duplicate: dedup is by turn, never by matching text.
    expect((await s.control(c, "POST", "/api/test/script", { replies: [{ text: "and again", tools: [postIt] }] })).status).toBe(200);
    expect((await c.post(a.dmId, `post it again ${letters()}`)).status).toBe(201);
    await expect.poll(async () => (await c.messages(room.id)).filter((m) => m.text === said).length, { timeout: 15_000 }).toBe(2);
  });

  test("delivery: a message is not marked handled until a retry finishes, and one sent after the restart is not dropped", async () => {
    test.fail(true, PENDING);
    let c = await s.start();
    const first = `first ${letters()}`;
    const a = await heldTurn(c, first);
    await s.kill();
    c = await s.start();
    await expect.poll(async () => (await s.turns(c)).filter((t) => t.agentId === a.id).length, { timeout: 20_000 }).toBe(1);
    const second = `second ${letters()}`;
    expect((await c.post(a.dmId, second)).status).toBe(201);
    await s.release(c);
    // Both messages reach the agent: in the retry, or the second in the turn after it. Never dropped.
    await expect.poll(async () => {
      const ps = (await s.turns(c)).filter((t) => t.agentId === a.id).map((t) => t.prompt).join("\n");
      return ps.includes(first) && ps.includes(second);
    }, { timeout: 20_000 }).toBe(true);
    await expect.poll(async () => replies(await c.messages(a.dmId), a.id).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  });
});
