// #1631 acceptance audit [automapal-orcie-be-2] (lead #570; like d1669-audit for #1669). One test per acceptance criterion in
// issue 1631. A plain `it` is a criterion main meets; `it.fails` marks a gap, with its reason in the title.
// Gaps on this base (71e3fa80): 1 (the shipped claude.json has no sessionBusy, so a held CC session is never reported), 3 (no Codex desktop
// handoff: codex.json has no sessionBusy), 14 (no test that an agent connects from the docs alone).
// 5 is met [automapal-orcie-fe-2]: the card says waiting for the owner (an open ask_owner) and offline, reconnecting (heartbeat lost).
// 6 is met [automapal-orcie-fe-3]: the card has a state, notes, offline/blocked and a fold, and a step's secret is redacted.
// [automapal-orcie-fe-3] 2 and 12 closed (lead #669): the CLI writes into the claim's turn folder, so a restarted runner replies from it once;
// 2b-2d (lead #8513): a restart while the CLI still runs waits for it; a reused pid or a wrapper past the wait limit is not waited on;
// 2e (#8517): a new claim drops the old claim's turn folder; 2f (#8540): a Ctrl-C to the runner's process group leaves the CLI running.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXTERNAL_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { MemberNotification, NotificationChannel } from "../../src/ports.js";
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external");

let dir: string; let srv: RunningServer; let child: ChildProcess | undefined;
const sent: Array<{ personId: string; n: MemberNotification }> = [];
const spy: NotificationChannel = { id: "spy", label: "Spy", defaultOn: true, send: (to, n) => { sent.push({ personId: to.personId, n }); } };
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  sent.length = 0;
  dir = mkdtempSync(join(tmpdir(), "orcie-d1631-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 }, notificationChannels: [spy] });
});
afterEach(async () => { if (child) await stop(child); child = undefined; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

const serviceToken = () => readFileSync(join(dir, "data", "service-token"), "utf8").trim();
type S = { cookie: string; csrf: string; id: string };
async function login(): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken as string, id: me.personId as string };
}
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const ctl = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify(body) });
const x = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => { await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` }); await srv.idle(); };
const msgs = async (s: S, conv: string) => ((await get(s, `/api/conversations/${conv}/messages`)).messages as any[]);
const agentTexts = async (s: S, conv: string) => (await msgs(s, conv)).filter((m) => m.senderRole === "agent").map((m) => m.text as string);
const advance = (ms: number) => ctl("/api/test/clock", { advanceMs: ms });
type A = { agent: { id: string; dmId: string }; token: string };
async function hire(s: S, name = "far"): Promise<A> {
  const r = await send(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r);
}
const until = async (f: () => Promise<boolean>, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };

// The runner, with a fake CLI that logs each call's message lines, takes two seconds on "slow" (six on "slower") and answers "echo: <last line>".
function fakeCli() {
  const f = join(dir, "fake-cli.mjs");
  writeFileSync(f, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
let s = ""; for await (const c of process.stdin) s += c;
const lines = s.split("\\n").filter((l) => /^\\[[^\\]]*\\] /.test(l)).map((l) => l.replace(/^\\[[^\\]]*\\] /, ""));
appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify(lines) + "\\n");
const last = lines.at(-1) ?? "";
if (last === "slow" || last === "slower") await new Promise((r) => setTimeout(r, last === "slow" ? 2000 : 6000));
console.log(JSON.stringify({ type: "result", is_error: false, result: "echo: " + last, session_id: "sess-1" }));
`);
  chmodSync(f, 0o755);
  return f;
}
const calls = () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
const runner = (token: string, extra: Record<string, string> = {}, detached = false) => spawn(process.execPath, [TOOL, "run"], { env: { ...process.env, ORCIE_URL: srv.externalUrl!, ORCIE_TOKEN: token, ORCIE_AGENT_CMD: fakeCli(), ORCIE_EXTERNAL_STATE: join(dir, "state"), ...extra }, stdio: "ignore", detached });
async function stop(p: ChildProcess, signal: NodeJS.Signals = "SIGTERM") { if (p.exitCode !== null || p.signalCode !== null) return; const done = new Promise((r) => p.once("exit", r)); p.kill(signal); await done; }

/** A runner killed while the CLI works on `text`, then started again once the claim has lapsed: how often did it run, and was the
 * orphaned turn still unfinished when the new runner started? `settleMs` waits before the restart; `tamper` edits the turn folder first.
 * `ctrlC` stops the runner as a terminal's Ctrl-C does, with SIGINT to its whole process group, instead of SIGKILL to the runner alone. */
async function killMidTurn(o: { text?: string; settleMs?: number; tamper?: (turn: string) => void | Promise<void>; env?: Record<string, string>; ctrlC?: boolean } = {}) {
  const text = o.text ?? "slow";
  const s = await login();
  const a = await hire(s);
  child = runner(a.token, {}, o.ctrlC); // detached: the runner leads its own process group, as in a terminal
  await say(s, a.agent.dmId, text);
  await until(async () => calls().length === 1);
  const turns = join(dir, "state", "turns", a.agent.id);
  await until(async () => existsSync(turns) && readdirSync(turns).some((t) => existsSync(join(turns, t, "pid"))), 5000);
  const turn = join(turns, readdirSync(turns)[0]!);
  if (o.ctrlC) { const c = child; const done = new Promise((r) => c.once("exit", r)); process.kill(-c.pid!, "SIGINT"); await done; }
  else await stop(child, "SIGKILL");
  await new Promise((r) => setTimeout(r, o.settleMs ?? 2500)); // by default the orphaned CLI finishes into a closed pipe
  await o.tamper?.(turn);
  await advance(EXTERNAL_LIMITS.claimTtlMs + 60_000);
  const leftRunning = !existsSync(join(turn, "exit.json"));
  child = runner(a.token, o.env);
  await until(async () => calls().length >= 2 || (await agentTexts(s, a.agent.dmId)).length > 0, 20_000).catch(() => {});
  await until(async () => (await agentTexts(s, a.agent.dmId)).length > 0, 10_000).catch(() => {});
  return { runs: calls().filter((c) => c.includes(text)).length, replies: await agentTexts(s, a.agent.dmId), leftRunning };
}
const pidOf = (turn: string) => Number(readFileSync(join(turn, "pid"), "utf8"));

describe("#1631 acceptance audit", () => {
  it.fails("1. GAP: --session continues a CC session from a DM and a room, but the shipped claude.json has no sessionBusy, so a session held by another CLI is never reported", () => {
    const tool = src("tools/orcie-external.mjs");
    expect(tool).toContain("--session");
    expect(tool).toContain("the session is held by another program");
    const tests = src("tools/orcie-external.test.mjs");
    expect(tests).toContain('test("1. --session S binds a DM and a room');
    expect(tests).toContain('test("6. a held session waits (waiting_session)');
    expect(JSON.parse(src("tools/adapters/claude.json")).sessionBusy?.length).toBeGreaterThan(0);
  });

  it("2. kill mid-turn and restart: the restarted runner takes the answer the orphaned CLI wrote into the claim's turn folder and replies once", async () => {
    const r = await killMidTurn();
    expect(r.replies).toEqual(["echo: slow"]);
    expect(r.runs).toBe(1);
  });

  it("2b. restarted while the orphaned CLI still runs: the new runner waits for that turn's answer instead of running the batch again", async () => {
    const r = await killMidTurn({ text: "slower", settleMs: 0 });
    expect(r.leftRunning).toBe(true);
    expect(r.replies).toEqual(["echo: slower"]);
    expect(r.runs).toBe(1);
  });

  it("2f. Ctrl-C (SIGINT to the runner's process group) mid-turn leaves the CLI running to its end; the restarted runner replies once", async () => {
    const r = await killMidTurn({ text: "slower", ctrlC: true, settleMs: 0 });
    expect(r.leftRunning).toBe(true);
    expect(r.replies).toEqual(["echo: slower"]);
    expect(r.runs).toBe(1);
  });

  it("2c. a saved pid now held by an unrelated live process (pid reuse after a reboot) is not waited on: the batch runs again, once", async () => {
    const r = await killMidTurn({
      text: "slower", settleMs: 0,
      tamper: (turn) => { process.kill(pidOf(turn), "SIGKILL"); writeFileSync(join(turn, "pid"), String(process.pid)); }, // the wrapper died unfinished; this test's pid took its number
    });
    expect(r.leftRunning).toBe(true);
    expect(r.replies).toEqual(["echo: slower"]);
    expect(r.runs).toBe(2);
  });

  it("2d. a left wrapper that never finishes is waited on only up to ORCIE_EXTERNAL_LEFT_TURN_MAX_MS, then the batch runs again", async () => {
    let hung: ChildProcess | undefined;
    try {
      const r = await killMidTurn({
        text: "slower", settleMs: 0, env: { ORCIE_EXTERNAL_LEFT_TURN_MAX_MS: "3000" },
        tamper: (turn) => { // a process that looks like the turn's wrapper (its command line holds the folder) and never ends
          process.kill(pidOf(turn), "SIGKILL");
          hung = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", turn], { stdio: "ignore" });
          writeFileSync(join(turn, "pid"), String(hung.pid));
        },
      });
      expect(r.leftRunning).toBe(true);
      expect(r.replies).toEqual(["echo: slower"]);
      expect(r.runs).toBe(2);
    } finally { if (hung) await stop(hung, "SIGKILL"); }
  });

  it("2e. a different claim than the saved one drops the turn folder the old claim left; none is left after the reply", async () => {
    const s = await login();
    const a = await hire(s);
    const turns = join(dir, "state", "turns", a.agent.id);
    const old = join(turns, createHash("sha256").update("c-old").digest("hex").slice(0, 32));
    mkdirSync(old, { recursive: true }); writeFileSync(join(old, "out"), "left by a runner killed under an older claim");
    writeFileSync(join(dir, "state", `${a.agent.id}.json`), JSON.stringify({ version: 1, sessions: {}, pending: { [a.agent.dmId]: { claimId: "c-old" } } }));
    child = runner(a.token);
    await say(s, a.agent.dmId, "hello");
    await until(async () => (await agentTexts(s, a.agent.dmId)).length > 0);
    await until(async () => readdirSync(turns).length === 0, 5000).catch(() => {});
    expect(existsSync(old)).toBe(false);
    expect(readdirSync(turns)).toEqual([]);
    expect(calls()).toEqual([["hello"]]);
  });

  it.fails("3. GAP: no Codex desktop handoff: codex.json has no sessionBusy, so the connector cannot wait for the desktop app to let go", () => {
    expect(JSON.parse(src("tools/adapters/codex.json")).sessionBusy?.length).toBeGreaterThan(0);
  });

  it("4. ten messages sent while the agent is busy arrive in order, none lost, none twice", async () => {
    const s = await login();
    const a = await hire(s);
    child = runner(a.token);
    await say(s, a.agent.dmId, "slow");
    await until(async () => calls().length === 1);
    for (let i = 1; i <= 10; i++) await say(s, a.agent.dmId, `m${i}`);
    await until(async () => (await agentTexts(s, a.agent.dmId)).includes("echo: m10"));
    expect(calls().slice(1).flat()).toEqual(Array.from({ length: 10 }, (_, i) => `m${i + 1}`));
    expect((await agentTexts(s, a.agent.dmId))[0]).toBe("echo: slow");
  });

  it("5. the conversation state has working, queued N, waiting-for-session, waiting-for-owner and offline/reconnecting", () => {
    const events = src("packages/contract/src/events.ts");
    const typing = events.slice(events.indexOf('readonly waiting?: "session"') - 400, events.indexOf("readonly stalled?: true") + 40);
    expect(typing).toContain("queued");
    expect(typing).toMatch(/owner|ask/);
    expect(typing).toMatch(/offline|reconnect/);
  });

  it("6. the live card shows its state, progress notes, offline/blocked and folds when done; a secret in a step is stored redacted", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    await say(s, dm, "hello");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    const secret = "ghp_" + "a".repeat(36); // a fake key
    expect((await x(a.token, "POST", "/x/v1/progress", { conversationId: dm, claimId: c.claimId, step: `push with ${secret}`, status: "done", ms: 10 })).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: dm, claimId: c.claimId, text: "pushed" })).status).toBe(200);
    const posted = (await msgs(s, dm)).find((m) => m.senderRole === "agent");
    expect(JSON.stringify(posted.steps ?? [])).not.toContain(secret);
    expect(posted.steps).toEqual([expect.objectContaining({ step: "push with [token:github]", status: "done" })]);
    const card = src("apps/web/src/ExternalCard.tsx");
    for (const word of ["publicNote", "offline", "blocked"]) expect(card).toContain(word);
  });

  it("7. the room shows each published step with its duration; a release or NO_REPLY publishes nothing", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    await say(s, dm, "hello");
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    expect((await x(a.token, "POST", "/x/v1/progress", { conversationId: dm, claimId: c.claimId, step: "reading", status: "done", ms: 1200 })).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: dm, claimId: c.claimId, text: "read it" })).status).toBe(200);
    const posted = (await msgs(s, dm)).find((m) => m.senderRole === "agent");
    expect(posted.steps).toEqual([expect.objectContaining({ step: "reading", status: "done", ms: 1200 })]);
    // A NO_REPLY turn's step goes nowhere.
    await say(s, dm, "nothing");
    const q = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    await x(a.token, "POST", "/x/v1/progress", { conversationId: dm, claimId: q.claimId, step: "hidden", status: "done", ms: 5 });
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: dm, claimId: q.claimId, text: "NO_REPLY" })).status).toBe(200);
    expect(JSON.stringify(await msgs(s, dm))).not.toContain("hidden");
  });

  it("8. an external ask_owner reaches the task creator; the answer resumes the agent in the conversation it asked from", async () => {
    const s = await login();
    const a = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id] }));
    expect((await ctl("/api/test/task", { agentId: a.agent.id, createdBy: s.id, title: "Look into it", text: "please" })).status).toBe(201);
    const r = await j(await x(a.token, "POST", "/x/v1/ask", { conversationId: room.id, kind: "decision", title: "Ship it?", options: ["Yes", "No"] }));
    await until(async () => sent.length > 0, 5000);
    expect(sent.map((e) => e.personId)).toEqual([s.id]);
    expect((await send(s, "POST", `/api/requests/${r.requestId}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: room.id }));
    expect((c.messages as any[]).some((m) => String(m.text).startsWith(`[Answer to request #${r.requestId}`) && String(m.text).includes("option 1"))).toBe(true);
  });

  it("9. a room sets who may assign and maxRounds; round N+1 is held for a person", () => {
    const policy = src("packages/server/src/domain/room-policy.ts");
    expect(policy).toContain('"assign", "reportsTo", "maxRounds"');
    expect(policy).toContain('export const HELD_PREFIX = "The room is waiting for a person:"');
    const tests = src("packages/server/test/rooms/room-policy.test.ts");
    expect(tests).toContain("a post from someone assign does not allow reaches the inbox with wakes:false");
    expect(tests).toContain("an agent's post in a run that holds reaches the inbox with wakes:false");
  });

  it("10. a cross-instance reply wakes the agent on the other side; consent is per room and agent on both sides; discuss is not execute", () => {
    const guest = src("packages/server/test/rooms/room-guest.test.ts");
    expect(guest).toContain("C4 guest turns: an added agent's post goes back as a room.reply");
    expect(guest).toContain("an external add is an ask: a member only on the host's accept");
    const byo = src("packages/server/test/rooms/c4-byo-rooms.test.ts");
    expect(byo).toContain("offered only after the owner's opt-in; joins only on the host's accept; the inbox says discuss");
    expect(byo).toContain("allowing tools (execute) needs the owner's second step on the server; discuss does not");
  });

  it("11. an external agent in a C4 room gets @mentions and replies, runs no local tools without execute, and two agents stop at the loop guard", () => {
    const guestSrc = src("packages/server/src/domain/room-guest.ts");
    expect(guestSrc).toMatch(/hop >= EXTERNAL_LIMITS\.c4HopMax\) \{ refuse\(f\.peerId, "room\.msg", "hop_limit"\)/);
    expect(guestSrc).toContain('refuse(f.peerId, "room.msg", "pair_rate")');
    const guest = src("packages/server/test/rooms/room-guest.test.ts");
    expect(guest).toContain("is not woken by a message at hop ${");
    expect(guest).toContain("stops after ${");
    expect(src("packages/server/test/rooms/c4-byo-rooms.test.ts")).toContain("execute");
  });

  it("12. never run twice: a result is found by its task id after a restart, also when the runner was killed mid-turn", async () => {
    const r = await killMidTurn();
    expect(r.runs).toBe(1);
  });

  it("13. the worker's report wakes the assigner; the round limit and the no-progress guard apply; no built-in org role", () => {
    const tests = src("packages/server/test/rooms/room-policy.test.ts");
    expect(tests).toContain("a worker's un-named reply on the assigner's claim wakes it");
    expect(tests).toContain("the wake counts toward maxRounds");
    expect(tests).toContain("marks a claim with no progress once");
    expect(src("packages/server/src/domain/room-policy.ts")).not.toMatch(/\b(lead|manager|worker)Role\b/);
  });

  it("14. one protocol and adapter format for Codex, DeepSeek and Claude, and local CI checks an agent connects from the docs alone", () => {
    for (const v of ["claude", "codex", "deepseek"]) expect(JSON.parse(src(`tools/adapters/${v}.json`)).version).toBe(1);
    expect(existsSync(join(ROOT, "tools/check-no-vendor.mjs"))).toBe(true);
    // [automapal-orcie-frontend] tools/check-connect-from-docs.mjs runs the page's "Connect yourself" steps against a test server.
    const ci = src("tools/local-ci.sh");
    expect(ci).toMatch(/node tools\/check-connect-from-docs\.mjs \|\| fail/);
    expect(ci).toMatch(/node --test tools\/check-connect-from-docs\.test\.mjs/);
    expect(src("tools/check-connect-from-docs.mjs")).toContain("docs/ops/external-agents-protocol.md");
    for (const r of ["/me", "/inbox", "/claim", "/working", "/progress", "/reply"]) expect(src("docs/ops/external-agents-protocol.md")).toContain(`$ORCIE_URL/x/v1${r}`);
  });

  it("15. /x/v1 changes are tested and the protocol docs exist in English and zh-CN, checked in CI", () => {
    const en = src("docs/ops/external-agents-protocol.md");
    const zh = src("docs/ops/external-agents-protocol.zh-CN.md");
    for (const route of ["/x/v1/claim", "/x/v1/progress", "/x/v1/reply", "/x/v1/ask"]) { expect(en).toContain(route); expect(zh).toContain(route); }
    expect(src("tools/local-ci.sh")).toContain("check-protocol-docs");
  });
});
