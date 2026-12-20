import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

/** How long a fake agent's reply may take on a loaded machine. */
const REPLY_MS = 45_000;

// Restart (L1, spec 02 "survives restarts", 09 up/down, scenario 27): what the owner built is still there after a restart.
// Part 1 drives the real operator commands (`./orcie setup --fake`, `down`, `up`) on a throwaway data folder and port.
// Part 2 restarts a server with the test controls on, to see what only the agent sees: its memory and its provider session.
// Neither part touches the suite's own server or data folder.

const ROOT = path.resolve(__dirname, "../../..");
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

/** A minimal owner client on one port: cookie jar, CSRF and Origin, JSON in and out. */
class Client {
  cookie = ""; csrf = "";
  constructor(readonly port: number) {}
  get base() { return `http://127.0.0.1:${this.port}`; }
  async req(method: string, route: string, body?: unknown, extra: Record<string, string> = {}) {
    // A fresh connection per request: a kept-alive socket can outlive a server restart (or race its idle close) and reset.
    const headers: Record<string, string> = { connection: "close", ...extra };
    if (this.cookie) headers.cookie = this.cookie;
    if (method !== "GET") { headers.origin = this.base; if (this.csrf) headers["x-csrf-token"] = this.csrf; }
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(this.base + route, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(";")[0]).join("; ");
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json };
  }
  async useLink(link: string) {
    const u = new URL(link);
    expect(u.hostname).toBe("127.0.0.1");
    const r = await this.req("GET", u.pathname + u.search);
    expect(r.status, "the one-time link signs in").toBe(303);
    await this.refresh();
  }
  async refresh() {
    const s = await this.req("GET", "/api/session");
    expect(s.status).toBe(200);
    this.csrf = s.json.csrfToken;
  }
  post(conversationId: string, text: string) {
    return this.req("POST", `/api/conversations/${conversationId}/messages`, { text, clientMessageId: `rs-${Date.now()}-${letters()}` });
  }
  async messages(conversationId: string) {
    const r = await this.req("GET", `/api/conversations/${conversationId}/messages`);
    expect(r.status).toBe(200);
    return r.json.messages as Array<{ seq: number; senderId: string; text: string }>;
  }
}

/** Reads the event stream for a moment and returns the frames' ids and types. */
function readEvents(c: Client, lastEventId: number, ms = 1500) {
  return new Promise<Array<{ id: number; type: string }>>((resolve, reject) => {
    const out: Array<{ id: number; type: string }> = [];
    const req = http.get({ host: "127.0.0.1", port: c.port, path: "/api/events", headers: { cookie: c.cookie, "last-event-id": String(lastEventId) } }, (res) => {
      let buf = "";
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const f = buf.slice(0, i); buf = buf.slice(i + 2);
          const id = /^id: (\d+)$/m.exec(f); const data = /^data: (.*)$/m.exec(f);
          if (id && data) out.push({ id: Number(id[1]), type: String(JSON.parse(data[1]!).type) });
        }
      });
    });
    req.on("error", reject);
    setTimeout(() => { req.destroy(); resolve(out); }, ms);
  });
}

test.describe("restart with the operator commands (fake mode)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });
  let dir = ""; let port = 0; let env: NodeJS.ProcessEnv = {};
  const orcie = (...args: string[]) => {
    const r = spawnSync("./orcie", args, { cwd: ROOT, env, encoding: "utf8", timeout: 240_000, stdio: ["ignore", "pipe", "pipe"] });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const signIn = async () => {
    const r = orcie("signin");
    expect(r.code, r.out).toBe(0);
    const c = new Client(port);
    await c.useLink(r.out.trim().split("\n").pop()!);
    return c;
  };

  test.beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-restart-"));
    port = await freePort();
    // Only what the commands need; ORCIE_PORT is set so `signin` cannot reach the suite's own server.
    env = { PATH: process.env.PATH, HOME: process.env.HOME, ORCIE_DATA_DIR: dir, ORCIE_WORKSPACE: `qa-restart-${letters()}`, ORCIE_PORT: String(port) };
    const r = orcie("setup", "--fake", "--yes", `--port=${port}`);
    expect(r.code, r.out).toBe(0);
  });
  test.afterAll(() => {
    if (!dir) return;
    orcie("down");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("agents, rooms, history, the event log and sign-ins survive down and up; a new service token is written", async ({ browser }) => {
    // Each agent reply waits up to REPLY_MS: on this Mac, with the team's agents busy in Docker, one took over 15 s (134a8906 at the
    // reply after up; again before the restart). Three such waits plus a down and an up need more than the default 60 s.
    test.setTimeout(180_000);
    const c = await signIn();
    // A browser signed in through its own one-time link, with an open page, kept across the restart.
    const link = orcie("signin");
    expect(link.code, link.out).toBe(0);
    const ctx = await browser.newContext({ baseURL: `http://127.0.0.1:${port}` });
    const page = await ctx.newPage();
    await page.goto(link.out.trim().split("\n").pop()!);
    await expect(page.getByTestId("conversation-list")).toBeVisible();
    const name = `Keeper${letters()}`;
    const made = await c.req("POST", "/api/agents", { name, providerId: "fake", resources: { cpus: 2, memoryMb: 3072 } });
    expect(made.status).toBe(201);
    const keeper = made.json;
    const room = await c.req("POST", "/api/rooms", { title: `restart room ${letters()}`, agentIds: [keeper.id, "echo"] });
    expect(room.status).toBe(201);
    const marker = `before-restart-${letters()}`;
    expect((await c.post("dm-echo", marker)).status).toBe(201);
    await expect.poll(async () => (await c.messages("dm-echo")).length, { timeout: REPLY_MS }).toBeGreaterThanOrEqual(2);
    expect((await c.post(room.json.id, `@${name} ${marker} in the room`)).status).toBe(201);
    await expect.poll(async () => (await c.messages(room.json.id)).some((m) => m.senderId === keeper.id), { timeout: REPLY_MS }).toBe(true);

    const agentsBefore = (await c.req("GET", "/api/agents")).json.agents;
    const convsBefore = (await c.req("GET", "/api/conversations")).json.conversations.map((x: any) => ({ id: x.id, kind: x.kind, title: x.title, lastSeq: x.lastSeq }));
    const dmBefore = await c.messages("dm-echo");
    const roomBefore = await c.messages(room.json.id);
    const tokenBefore = fs.readFileSync(path.join(dir, "service-token"), "utf8");
    const lastEvent = (await readEvents(c, 0, 1000)).map((e) => e.id).reduce((a, b) => Math.max(a, b), 0);
    expect(lastEvent, "the event log has entries").toBeGreaterThan(0);

    const down = orcie("down");
    expect(down.code, down.out).toBe(0);
    expect((await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => undefined))?.status, "nothing answers after down").toBeUndefined();
    const again = orcie("down");
    expect(again.code, "a second down says nothing was running").toBe(1);
    expect(again.out).toContain("Nothing was running");

    const up = orcie("up");
    expect(up.code, up.out).toBe(0);
    expect(fs.readFileSync(path.join(dir, "service-token"), "utf8"), "a new service token on each start").not.toBe(tokenBefore);
    const c2 = await signIn();

    expect((await c2.req("GET", "/api/agents")).json.agents, "same agents, roles and resources; HR and echo not duplicated").toEqual(agentsBefore);
    const convsAfter = (await c2.req("GET", "/api/conversations")).json.conversations.map((x: any) => ({ id: x.id, kind: x.kind, title: x.title, lastSeq: x.lastSeq }));
    expect(convsAfter).toEqual(convsBefore);
    expect(await c2.messages("dm-echo")).toEqual(dmBefore);
    expect(await c2.messages(room.json.id)).toEqual(roomBefore);

    // New traffic continues the numbering, and a client resuming from before the restart misses nothing.
    const after = `after-restart-${letters()}`;
    const p = await c2.post("dm-echo", after);
    expect(p.status).toBe(201);
    expect(p.json.message.seq).toBe(dmBefore[dmBefore.length - 1]!.seq + 1);
    await expect.poll(async () => (await c2.messages("dm-echo")).length, { timeout: REPLY_MS }).toBe(dmBefore.length + 2);
    const replay = await readEvents(c2, lastEvent);
    expect(replay.length, "events after the old id are replayed").toBeGreaterThan(0);
    expect(replay.some((e) => e.type === "resync"), "no resync needed for an id from before the restart").toBe(false);
    expect(replay.every((e) => e.id > lastEvent)).toBe(true);
    expect(replay.map((e) => e.id)).toEqual([...replay.map((e) => e.id)].sort((a, b) => a - b));

    // Sign-ins survive (lead's decision, 87de9aa): the old cookie and its anti-forgery token still work.
    expect((await c.req("GET", "/api/session")).status, "the old sign-in after a restart").toBe(200);
    const kept = `kept-session-${letters()}`;
    expect((await c.post("dm-echo", kept)).status, "a write with the old cookie and CSRF token").toBe(201);
    await page.goto("/c/dm-echo");
    await expect(page.getByTestId("message-list")).toBeVisible();
    await expect(page.getByTestId("signed-out")).toHaveCount(0);
    const typed = `typed-after-restart-${letters()}`;
    await page.getByTestId("composer-input").fill(typed);
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("message-list")).toContainText(typed);
    await ctx.close();
  });
});

test.describe("restart with the test controls: the agent's memory and provider session", () => {
  // Known flaky (about 1 in 5 full-suite runs, never reproduced alone): one retry, and the server's own log is attached
  // to a failure so the cause can be found. Root cause tracked as a separate QA item.
  test.describe.configure({ mode: "serial", timeout: 120_000, retries: 1 });
  let dir = ""; let port = 0; let server: ChildProcess | undefined; let logs = "";
  const token = () => fs.readFileSync(path.join(dir, "service-token"), "utf8").trim();
  const start = async () => {
    try { fs.rmSync(path.join(dir, "service-token")); } catch { /* first start */ }
    server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
      cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: dir, ORCIE_PORT: String(port), ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: "qa-restart-mem" },
    });
    server.stdout?.on("data", (d) => { logs += d; }); server.stderr?.on("data", (d) => { logs += d; });
    server.once("exit", (code, sig) => { logs += `\n[server exited: ${code ?? sig}]\n`; });
    await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
    await expect.poll(() => fs.existsSync(path.join(dir, "service-token"))).toBe(true);
    const c = new Client(port);
    expect((await c.req("POST", "/api/test/login", { as: "owner" }, { authorization: `Bearer ${token()}` })).status).toBe(200);
    await c.refresh();
    return c;
  };
  const stop = async () => {
    const s = server; server = undefined;
    if (!s || s.exitCode !== null) return;
    const gone = new Promise((r) => s.once("exit", r));
    s.kill("SIGTERM");
    await gone;
  };
  const control = (c: Client, method: string, route: string, body?: unknown) => c.req(method, route, body, { authorization: `Bearer ${token()}` });
  const turns = async (c: Client) => (await control(c, "GET", "/api/test/turns")).json.turns as Array<{ agentId: string; prompt: string; sessionIn: string | null; sessionOut: string; toolResults: Array<{ ok: boolean }> }>;

  test.beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-restart-mem-"));
    port = await freePort();
  });
  test.afterEach(async ({}, info) => {
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: logs || "(empty)", contentType: "text/plain" });
    logs = "";
  });
  test.afterAll(async () => {
    await stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  test("the DM resumes its provider session, and a note saved before the restart reaches a new room", async () => {
    let c = await start();
    const name = `Mem${letters()}`;
    const a = (await c.req("POST", "/api/agents", { name, providerId: "fake" })).json;
    const fact = `tortoise-${letters()}`;
    expect((await control(c, "POST", "/api/test/script", { replies: [{ text: "noted", tools: [{ name: "remember", args: { text: `The owner's tortoise is ${fact}` } }] }] })).status).toBe(200);
    expect((await c.post(a.dmId, `My tortoise is ${fact}, please remember.`)).status).toBe(201);
    await expect.poll(async () => (await turns(c)).length, { timeout: 15_000 }).toBe(1);
    const first = (await turns(c))[0]!;
    expect(first.toolResults[0]?.ok, "remember succeeded").toBe(true);

    await stop();
    c = await start();

    expect((await c.post(a.dmId, "What is my tortoise called?")).status).toBe(201);
    await expect.poll(async () => (await turns(c)).length, { timeout: 15_000 }).toBe(1);
    const second = (await turns(c))[0]!;
    expect(second.agentId).toBe(a.id);
    expect(second.sessionIn, "the DM resumes its earlier provider session").toBe(first.sessionOut);
    // Notes reach a session when it is new (spec 03.2), so a room first used after the restart must show the note.
    const room = (await c.req("POST", "/api/rooms", { title: `after restart ${letters()}`, agentIds: [a.id] })).json;
    expect((await c.post(room.id, `@${name} what do you know about my pets?`)).status).toBe(201);
    await expect.poll(async () => (await turns(c)).some((t) => t.prompt.includes("my pets")), { timeout: 15_000 }).toBe(true);
    const third = (await turns(c)).find((t) => t.prompt.includes("my pets"))!;
    expect(third.agentId).toBe(a.id);
    expect(third.sessionIn, "a new room starts a new session").toBeNull();
    expect(third.prompt.match(/<memory>[\s\S]*?<\/memory>/)?.[0] ?? "", "the note saved before the restart is in the memory block").toContain(fact);
  });
});
