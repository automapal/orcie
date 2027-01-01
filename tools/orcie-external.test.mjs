// Tests for tools/orcie-external.mjs `run --session` and `sessions` (byo-agents §9.1, and the held session of §9.7), against an
// in-process fake /x/v1 and a fake CLI that records its argv, its stdin and whether its environment holds the token.
// node --test tools/orcie-external.test.mjs   [automapal-orcie-be-2]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { renewMs, sessionHeld, taskOf, validateAdapter } from "./orcie-external.mjs";

const TOOL = fileURLToPath(new URL("./orcie-external.mjs", import.meta.url));
const TOKEN = "fake-test-token-0123456789abcdef";
const AGENT = "agent-1";
const root = mkdtempSync(join(tmpdir(), "orcie-external-test-")); // the fake CLI runs from here, so it must allow exec
// The state dir holds <agent>.sock, and a unix socket path must fit in 104 bytes (macOS; 108 on Linux). The macOS tmpdir
// (/var/folders/.../T/) is too long for that, so the state goes under /tmp, which only needs to allow sockets, not exec.
const SOCK_MAX = 103;
const stateRoot = mkdtempSync(join(process.platform !== "win32" && existsSync("/tmp") ? "/tmp" : tmpdir(), "oe-"));
after(() => { rmSync(root, { recursive: true, force: true }); rmSync(stateRoot, { recursive: true, force: true }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = new Set(); // every runner started, killed at the end so a failed assertion never leaves one running
const servers = new Set(); // likewise every fake server
after(async () => { for (const c of children) c.kill("SIGKILL"); await Promise.all([...servers].map((x) => x.close())); });

/** A fake /x/v1 with the claim life cycle of §9.2: one open claim per conversation, reply by claim id, release on working off. */
async function fakeServer(convs = ["dm1", "room1"], { oldWorking = false } = {}) {
  const s = { msgs: [], seq: 0, pos: {}, claims: new Map(), created: [], replies: [], working: [] };
  s.post = (c, text) => s.msgs.push({ conversationId: c, seq: ++s.seq, text, senderName: "Owner", senderRole: "owner", tainted: false });
  const unseen = (c) => s.msgs.filter((m) => m.conversationId === c && m.seq > (s.pos[c] ?? 0));
  const open = (c) => [...s.claims.values()].find((x) => x.conversationId === c && x.state === "open");
  const item = (c) => ({ conversationId: c, kind: c.startsWith("dm") ? "owner-dm" : "room", title: c, messages: unseen(c) });
  const ready = () => convs.filter((c) => unseen(c).length && !open(c)).sort((a, b) => unseen(a)[0].seq - unseen(b)[0].seq);
  const srv = createServer(async (req, res) => {
    let raw = ""; for await (const ch of req) raw += ch;
    const body = raw ? JSON.parse(raw) : {};
    const out = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return out(401, { code: "unauthorized" });
    const route = (req.url ?? "").replace(/^\/x\/v1/, "");
    if (route === "/me") return out(200, { agentId: AGENT, name: "Ada" });
    if (route === "/hello") return out(200, { accepted: ["claim", "progress", "session"] });
    if (route === "/conversations") return out(200, { conversations: convs.map((c) => ({ conversationId: c, kind: item(c).kind, title: c })) });
    if (route.startsWith("/inbox")) {
      for (let i = 0; i < 10 && !ready().length; i++) await sleep(20);
      return out(200, { conversations: ready().map(item) });
    }
    if (route === "/claim") {
      const c = body.conversationId;
      if (open(c)) return out(409, { code: "claimed" });
      const ms = unseen(c); if (!ms.length) return out(200, { claimId: null, messages: [] });
      const cl = { claimId: randomBytes(16).toString("hex"), conversationId: c, upto: ms.at(-1).seq, state: "open" };
      s.claims.set(cl.claimId, cl); s.created.push(cl.claimId);
      return out(200, { claimId: cl.claimId, upto: cl.upto, ttlMs: 600_000, messages: ms });
    }
    if (route === "/working") {
      s.working.push(body);
      // The server's rule (external-api.ts, §9.7): `waiting` is "session", with on:true and a claimId. [automapal-orcie-be-4]
      // oldWorking: a server from before §9.7, which knows no `waiting`.
      if (Object.keys(body).some((k) => !["conversationId", "on", "claimId", ...(oldWorking ? [] : ["waiting"])].includes(k))
        || ("waiting" in body && (body.waiting !== "session" || body.on !== true || !body.claimId))) {
        // The old server's 400 is slow (150 ms, several 40 ms ticks): renewals queued meanwhile must not try `waiting` again.
        if (oldWorking) await sleep(150);
        return out(400, { code: "bad_body" });
      }
      if (body.claimId) {
        const cl = s.claims.get(body.claimId);
        if (!cl || cl.state !== "open") return out(404, { code: "not_found" });
        if (!body.on) s.claims.delete(body.claimId);
        else cl.waiting = body.waiting === "session";
      }
      return out(200, { ok: true });
    }
    if (route === "/reply") {
      const cl = s.claims.get(body.claimId);
      if (!cl || cl.conversationId !== body.conversationId) return out(404, { code: "not_found" });
      if (cl.state !== "done") { cl.state = "done"; s.pos[cl.conversationId] = cl.upto; s.replies.push({ conversationId: cl.conversationId, claimId: cl.claimId, text: body.text }); }
      return out(200, { posted: { seq: ++s.seq } });
    }
    return out(404, { code: "not_found" });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  s.url = `http://127.0.0.1:${srv.address().port}/x/v1`;
  s.close = () => { servers.delete(s); return new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }); };
  servers.add(s);
  return s;
}

/** A fake CLI (claude-json output): records one JSON line per run, holds the turn 300 ms (or turn-ms.txt) so overlapping turns show, and answers
 * "gone" for an id listed in gone.txt or "held" while held.txt exists. */
function fakeCli(dir) {
  const f = join(dir, "fake-cli.mjs");
  writeFileSync(f, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = ${JSON.stringify(dir)};
let stdin = ""; for await (const c of process.stdin) stdin += c;
const argv = process.argv.slice(2), i = argv.indexOf("--resume"), session = i >= 0 ? argv[i + 1] : undefined;
const start = Date.now();
const rec = (extra) => appendFileSync(join(dir, "runs.jsonl"), JSON.stringify({ argv, session, conv: /\\(conversation ([^)]+)\\)/.exec(stdin)?.[1],
  start, end: Date.now(), tokenInEnv: Object.values(process.env).some((v) => String(v).includes(${JSON.stringify(TOKEN)})), ...extra }) + "\\n");
const gone = existsSync(join(dir, "gone.txt")) ? readFileSync(join(dir, "gone.txt"), "utf8").split("\\n") : [];
if (session && gone.includes(session)) { rec({ gone: true }); process.stderr.write("No conversation found with session ID: " + session + "\\n"); process.exit(1); }
if (session && existsSync(join(dir, "held.txt"))) { rec({ held: true }); process.stderr.write("Error: Session Is In Use by another process\\n"); process.exit(1); }
await new Promise((r) => setTimeout(r, existsSync(join(dir, "turn-ms.txt")) ? Number(readFileSync(join(dir, "turn-ms.txt"), "utf8")) : 300));
rec({});
// rotate.txt: answer with a new session id even when resuming (a CLI that forks the session on resume).
const rotate = existsSync(join(dir, "rotate.txt"));
console.log(JSON.stringify({ result: "answer", session_id: (!rotate && session) || "fresh" + Math.random().toString(36).slice(2, 10) }));
`);
  chmodSync(f, 0o755);
  const adapter = join(dir, "adapter.json");
  writeFileSync(adapter, JSON.stringify({ version: 1, cmd: f, output: "json-result", args: [], resumeArgs: ["--resume", "{session}"], sessionBusy: ["session is in use"] }));
  return adapter;
}

function setup() {
  const dir = mkdtempSync(join(root, "case-"));
  const state = join(mkdtempSync(join(stateRoot, "s-")), "state");
  const sock = join(state, `${AGENT}.sock`);
  assert.ok(Buffer.byteLength(sock) <= SOCK_MAX, `the runner's socket path is ${Buffer.byteLength(sock)} bytes, over the unix limit: ${sock}`);
  return { dir, state, adapter: fakeCli(dir), file: join(state, `${AGENT}.json`),
    runs: () => (existsSync(join(dir, "runs.jsonl")) ? readFileSync(join(dir, "runs.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

function start(t, srv, args, extraEnv = {}) {
  const child = spawn(process.execPath, [TOOL, ...args], { env: { ...process.env, ORCIE_URL: srv.url, ORCIE_TOKEN: TOKEN, ORCIE_EXTERNAL_STATE: t.state,
    ORCIE_EXTERNAL_BUSY_RETRY_MS: "150", ORCIE_AGENT_ARGS: "", ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child); child.on("close", () => children.delete(child));
  const p = { child, out: "", err: "" };
  child.stdout.on("data", (d) => { p.out += d; }); child.stderr.on("data", (d) => { p.err += d; });
  p.done = new Promise((r) => child.on("close", (code) => r(code)));
  p.stop = async () => { child.kill("SIGTERM"); await p.done; };
  return p;
}
/** The runner's exit code, or a failure after `ms`: a runner that should have exited but runs on fails the test instead of hanging it. */
function exited(p, ms = 10_000) {
  let t; const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`the runner did not exit within ${ms} ms: ${p.err}`)), ms); });
  return Promise.race([p.done, timeout]).finally(() => clearTimeout(t));
}
async function until(cond, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timed out"); await sleep(25); }
}

test("1. --session S binds a DM and a room: one turn each, both resume S, in arrival order, never at once", async () => {
  const t = setup(), srv = await fakeServer();
  srv.post("dm1", "first"); srv.post("room1", "second");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S1"]);
  try { await until(() => srv.replies.length === 2); } finally { await p.stop(); await srv.close(); }
  const runs = t.runs();
  assert.equal(runs.length, 2, p.err);
  assert.deepEqual(runs.map((r) => r.session), ["S1", "S1"]);
  assert.deepEqual(runs.map((r) => r.conv), ["dm1", "room1"], "arrival order, and each prompt names its conversation");
  assert.ok(runs[0].end <= runs[1].start, "the second turn starts after the first ended");
  assert.deepEqual(srv.replies.map((r) => r.conversationId), ["dm1", "room1"], "each reply goes only to its conversation");
  const st = JSON.parse(readFileSync(t.file, "utf8"));
  assert.deepEqual(st.sessions, { dm1: "S1", room1: "S1" });
});

test("2. unbound conversations keep their own sessions; only the listed conversation is bound", async () => {
  const t = setup(), srv = await fakeServer();
  const first = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S2", "--conversation", "dm1"]);
  srv.post("room1", "own"); srv.post("dm1", "bound");
  try { await until(() => srv.replies.length === 2); } finally { await first.stop(); }
  let runs = t.runs();
  const room = runs.find((r) => r.conv === "room1"), dm = runs.find((r) => r.conv === "dm1");
  assert.equal(room.session, undefined, "room1 starts its own session, as before");
  assert.equal(dm.session, "S2");
  const own = JSON.parse(readFileSync(t.file, "utf8")).sessions.room1;
  assert.match(own, /^fresh/);
  // A later run without --session keeps both: the binding for dm1, room1's own session.
  const again = start(t, srv, ["run", "--adapter", t.adapter]);
  srv.post("room1", "again"); srv.post("dm1", "again");
  try { await until(() => srv.replies.length === 4); } finally { await again.stop(); await srv.close(); }
  runs = t.runs().slice(2);
  assert.equal(runs.find((r) => r.conv === "room1").session, own);
  assert.equal(runs.find((r) => r.conv === "dm1").session, "S2");
});

test("3. a bad session id is refused at start with exit 2 and the state file is not written", async () => {
  const srv = await fakeServer();
  try {
    for (const bad of [";rm", "a".repeat(300), "-x", ""]) {
      const t = setup();
      const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", bad]);
      assert.equal(await exited(p), 2, `${bad.slice(0, 10)}: ${p.err}`);
      assert.match(p.err, /--session/);
      assert.equal(existsSync(t.file), false, "no state file");
    }
    // A conversation the agent is not in is refused the same way.
    const t = setup();
    const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S3", "--conversation", "elsewhere"]);
    assert.equal(await exited(p), 2, p.err);
    assert.equal(existsSync(t.file), false);
  } finally { await srv.close(); }
});

test("4. session gone on bound conversations: no reply, no fresh session saved, logged once, the claim kept", async () => {
  const t = setup(), srv = await fakeServer();
  writeFileSync(join(t.dir, "gone.txt"), "S4\n");
  srv.post("dm1", "one"); srv.post("room1", "two");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S4"]);
  try { await until(() => t.runs().length >= 1); await sleep(1500); } finally { await p.stop(); await srv.close(); }
  assert.equal(srv.replies.length, 0, "nothing posted");
  assert.ok(t.runs().every((r) => r.session === "S4"), "never a fresh session for a bound conversation");
  assert.deepEqual(JSON.parse(readFileSync(t.file, "utf8")).sessions, { dm1: "S4", room1: "S4" });
  assert.equal(p.err.match(/session S4 is gone/g)?.length, 1, p.err);
  const open = [...srv.claims.values()].filter((c) => c.state === "open");
  assert.equal(open.length, 1, "the batch stays claimed, not released (it lapses on the server)");
  assert.ok(!srv.working.some((w) => w.claimId && w.on === false), "no release");
});

test("5. state stays mode 600 after bind and unbind; sessions lists and unbinds; the token is in neither the file nor the turn", async () => {
  const t = setup(), srv = await fakeServer();
  srv.post("dm1", "hi");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S5"]);
  try { await until(() => srv.replies.length === 1); } finally { await p.stop(); }
  assert.equal(statSync(t.file).mode & 0o777, 0o600);
  const list = start(t, srv, ["sessions"]);
  assert.equal(await list.done, 0, list.err);
  assert.match(list.out, /^dm1\tS5\tbound$/m);
  assert.match(list.out, /^room1\tS5\tbound$/m);
  const un = start(t, srv, ["sessions", "--unbind", "dm1"]);
  assert.equal(await un.done, 0, un.err);
  const unknown = start(t, srv, ["sessions", "--unbind", "nope"]);
  assert.equal(await unknown.done, 2);
  await srv.close();
  const raw = readFileSync(t.file, "utf8"), st = JSON.parse(raw);
  assert.equal(statSync(t.file).mode & 0o777, 0o600);
  assert.equal(st.sessions.dm1, undefined); assert.equal(st.sessions.room1, "S5");
  assert.ok(!raw.includes(TOKEN), "no token in the state file");
  for (const r of t.runs()) { assert.equal(r.tokenInEnv, false); assert.ok(!r.argv.join(" ").includes(TOKEN)); }
});

test("6. a held session waits (waiting_session) under the same claim, then answers once", async () => {
  for (const bad of ["x", [], ["a", "b", "c", "d", "e", "f"], [""], ["a".repeat(201)], [1]]) {
    assert.throws(() => validateAdapter({ cmd: "x", output: "text", sessionBusy: bad }), /sessionBusy/);
  }
  const t = setup(), srv = await fakeServer();
  writeFileSync(join(t.dir, "held.txt"), "");
  srv.post("dm1", "hi");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S6"]);
  try {
    await until(() => t.runs().filter((r) => r.held).length >= 3);
    assert.equal(JSON.parse(readFileSync(t.file, "utf8")).pending.dm1.state, "waiting_session");
    rmSync(join(t.dir, "held.txt"));
    await until(() => srv.replies.length === 1);
  } finally { await p.stop(); await srv.close(); }
  assert.equal(srv.created.length, 1, "one claim from start to reply");
  assert.equal(srv.replies[0].claimId, srv.created[0]);
  assert.equal(t.runs().filter((r) => !r.held).length, 1, "one turn ran");
  assert.equal(p.err.match(/waiting_session/g)?.length, 1, p.err);
  assert.ok(!srv.working.some((w) => w.claimId && w.on === false), "the claim was never released while waiting");
  assert.ok(srv.working.some((w) => w.waiting === "session"), "the wait was sent as waiting:\"session\"");
  assert.ok(srv.working.every((w) => Object.keys(w).every((k) => ["conversationId", "on", "claimId", "waiting"].includes(k))), "only the body the server takes");
});

test("7. a bound conversation keeps its session when the CLI answers with another id", async () => {
  const t = setup(), srv = await fakeServer();
  writeFileSync(join(t.dir, "rotate.txt"), "");
  srv.post("dm1", "one");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S7", "--conversation", "dm1"]);
  try {
    await until(() => srv.replies.length === 1);
    srv.post("dm1", "two");
    await until(() => srv.replies.length === 2);
  } finally { await p.stop(); await srv.close(); }
  assert.deepEqual(t.runs().map((r) => r.session), ["S7", "S7"], "the second turn resumes S7, not the id the CLI printed");
  assert.equal(JSON.parse(readFileSync(t.file, "utf8")).sessions.dm1, "S7");
});

// byo-agents §9.7 runner part [automapal-orcie-be-4].
test("8. the state file has version 1; an older one without a version is read; one it cannot read stops the runner with exit 2", async () => {
  const srv = await fakeServer();
  try {
    // New: written with version 1.
    let t = setup();
    srv.post("dm1", "hi");
    let p = start(t, srv, ["run", "--adapter", t.adapter]);
    try { await until(() => srv.replies.length === 1); } finally { await p.stop(); }
    assert.equal(JSON.parse(readFileSync(t.file, "utf8")).version, 1);
    // Older (no version): read as it is, its saved answer replayed, and written back with version 1 and its other keys kept.
    t = setup();
    srv.post("room1", "again");
    const cl = { claimId: randomBytes(16).toString("hex"), conversationId: "room1", upto: srv.seq, state: "open" };
    srv.claims.set(cl.claimId, cl);
    mkdirSync(t.state, { recursive: true, mode: 0o700 });
    writeFileSync(t.file, JSON.stringify({ sessions: { room1: "old" }, pending: { room1: { claimId: cl.claimId, text: "saved" } }, bound: {}, extra: 7 }), { mode: 0o600 });
    p = start(t, srv, ["run", "--adapter", t.adapter]);
    try { await until(() => srv.replies.length === 2); } finally { await p.stop(); }
    assert.equal(srv.replies[1].text, "saved");
    const st = JSON.parse(readFileSync(t.file, "utf8"));
    assert.equal(st.version, 1); assert.equal(st.extra, 7); assert.equal(st.sessions.room1, "old");
    // One it cannot read: exit 2, the file untouched, nothing claimed. Also a newer version is kept, not lowered.
    for (const bad of ["{not json", "[]", "null", JSON.stringify({ version: "1", sessions: {} }), JSON.stringify({ version: 0 }), JSON.stringify({ sessions: [] })]) {
      t = setup();
      mkdirSync(t.state, { recursive: true, mode: 0o700 });
      writeFileSync(t.file, bad, { mode: 0o600 });
      const before = srv.created.length;
      p = start(t, srv, ["run", "--adapter", t.adapter]);
      assert.equal(await exited(p), 2, `${bad}: ${p.err}`);
      assert.match(p.err, /state file/);
      assert.equal(readFileSync(t.file, "utf8"), bad, "the file is left as it was");
      assert.equal(srv.created.length, before, "nothing claimed");
      const ls = start(t, srv, ["sessions"]);
      assert.equal(await exited(ls), 2, `sessions, ${bad}: ${ls.err}`);
    }
    t = setup();
    mkdirSync(t.state, { recursive: true, mode: 0o700 });
    writeFileSync(t.file, JSON.stringify({ version: 2, sessions: { dm1: "S" }, later: true }), { mode: 0o600 });
    p = start(t, srv, ["sessions"]);
    assert.equal(await exited(p), 0, p.err);
    const later = JSON.parse(readFileSync(t.file, "utf8"));
    assert.equal(later.version, 2); assert.equal(later.later, true);
  } finally { await srv.close(); }
});

test("9. the claim is renewed every 25 s, not a share of its ttl", async () => {
  assert.equal(renewMs({}), 25_000);
  assert.equal(renewMs({ ORCIE_EXTERNAL_RENEW_MS: "40" }), 40);
  assert.equal(renewMs({ ORCIE_EXTERNAL_RENEW_MS: "x" }), 25_000);
  const t = setup(), srv = await fakeServer();
  srv.post("dm1", "hi");
  const p = start(t, srv, ["run", "--adapter", t.adapter], { ORCIE_EXTERNAL_RENEW_MS: "40" });
  try { await until(() => srv.replies.length === 1); } finally { await p.stop(); await srv.close(); }
  // A 300 ms turn with 40 ms renewals: several, all on the claim (a ttl share would be 5 s or more: none).
  assert.ok(srv.working.filter((w) => w.on && w.claimId === srv.created[0]).length >= 4, JSON.stringify(srv.working));
});

test("10. while the session is held the renewals say waiting:\"session\"; the turn after it frees renews without", async () => {
  const t = setup(), srv = await fakeServer();
  writeFileSync(join(t.dir, "held.txt"), "");
  // A 5 s turn and a 3 s grace: a refusal (a node start) is well inside the grace, the real turn well past it, even on a slow CI.
  // [automapal-orcie-be-4] An 800 ms grace failed under load (release 19ecafc): one refusal's node start took longer, so two plain
  // renewals fell between the `waiting` ones.
  writeFileSync(join(t.dir, "turn-ms.txt"), "5000");
  srv.post("dm1", "hi");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S10"], { ORCIE_EXTERNAL_RENEW_MS: "40", ORCIE_EXTERNAL_BUSY_RETRY_MS: "400", ORCIE_EXTERNAL_BUSY_GRACE_MS: "3000" });
  try {
    await until(() => t.runs().filter((r) => r.held).length >= 3);
    const cl = srv.claims.get(srv.created[0]);
    assert.equal(cl.waiting, true, "the claim shows waiting_session");
    // From the first refusal on, every renewal carries it, retries included (no flicker back to open).
    const first = srv.working.findIndex((w) => w.waiting === "session");
    assert.ok(first >= 0 && srv.working.slice(first).length >= 6, JSON.stringify(srv.working));
    assert.ok(srv.working.slice(first).every((w) => w.waiting === "session"), JSON.stringify(srv.working.slice(first)));
    rmSync(join(t.dir, "held.txt"));
    const mark = srv.working.length;
    await until(() => srv.replies.length === 1);
    // The turn that ran (5 s) renewed without `waiting`, which cleared the state.
    const during = srv.working.slice(mark).filter((w) => w.on && w.claimId);
    assert.ok(during.some((w) => w.waiting === undefined), JSON.stringify(during));
    assert.equal(during.at(-1).waiting, undefined, "the last renewal before the reply is plain");
  } finally { await p.stop(); await srv.close(); }
  assert.equal(srv.created.length, 1);
});

test("11. the runner log names the task: the claim id's first 8 characters", async () => {
  assert.equal(taskOf("0123456789abcdef"), "01234567");
  const t = setup(), srv = await fakeServer();
  writeFileSync(join(t.dir, "held.txt"), "");
  srv.post("dm1", "hi");
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S11"]);
  try {
    await until(() => t.runs().some((r) => r.held));
    rmSync(join(t.dir, "held.txt"));
    await until(() => srv.replies.length === 1);
  } finally { await p.stop(); await srv.close(); }
  const task = srv.created[0].slice(0, 8);
  assert.match(p.err, new RegExp(`dm1: task ${task}: claimed`));
  assert.match(p.err, new RegExp(`dm1: task ${task}: waiting_session`));
  assert.match(p.err, new RegExp(`dm1: task ${task}: replied`));
});

test("12. a server that refuses waiting (from before §9.7) gets plain renewals, so the held claim is still renewed", async () => {
  const t = setup(), srv = await fakeServer(["dm1", "room1"], { oldWorking: true });
  writeFileSync(join(t.dir, "held.txt"), "");
  srv.post("dm1", "hi");
  // 40 ms ticks against a 150 ms 400: ticks fall while the first `waiting` renewal awaits its answer, by construction, not by load.
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S12"], { ORCIE_EXTERNAL_RENEW_MS: "40" });
  try {
    await until(() => t.runs().filter((r) => r.held).length >= 3);
    const first = srv.working.findIndex((w) => w.waiting === "session");
    assert.ok(first >= 0, "tried once");
    assert.equal(srv.working.filter((w) => w.waiting === "session").length, 1, "and not again after the 400");
    assert.ok(srv.working.slice(first + 1).filter((w) => w.on && w.claimId && w.waiting === undefined).length >= 3, JSON.stringify(srv.working));
    rmSync(join(t.dir, "held.txt"));
    await until(() => srv.replies.length === 1);
  } finally { await p.stop(); await srv.close(); }
  assert.equal(srv.created.length, 1);
});

// byo-agents §9.7 [automapal-orcie-be-4] (lead #8097): the plain renewal after a 400 on `waiting` goes out at once, not at the next tick.
test("13. after a server refuses waiting, the plain renewal is sent at once, not on the next 25 s tick", async () => {
  const t = setup(), srv = await fakeServer(["dm1", "room1"], { oldWorking: true });
  writeFileSync(join(t.dir, "held.txt"), "");
  srv.post("dm1", "hi");
  // A 60 s interval: no tick runs during this test, so any renewal after the refusal is the immediate one.
  const p = start(t, srv, ["run", "--adapter", t.adapter, "--session", "S13"], { ORCIE_EXTERNAL_RENEW_MS: "60000" });
  try {
    await until(() => srv.working.some((w) => w.waiting === "session"));
    const first = srv.working.findIndex((w) => w.waiting === "session");
    await until(() => srv.working.slice(first + 1).some((w) => w.on && w.claimId));
    const after = srv.working.slice(first + 1).filter((w) => w.on && w.claimId);
    assert.ok(after.length >= 1 && after[0].waiting === undefined && after[0].claimId === srv.working[first].claimId, JSON.stringify(srv.working));
    rmSync(join(t.dir, "held.txt"));
  } finally { await p.stop(); await srv.close(); }
});

// byo-agents §9.7 [automapal-orcie-be-4] (lead #8097): a read error other than ENOENT stops the runner too, not only bad contents.
test("14. a state file that exists but cannot be read (here a directory: EISDIR) stops run and sessions with exit 2", async () => {
  const srv = await fakeServer();
  try {
    const t = setup();
    mkdirSync(t.file, { recursive: true, mode: 0o700 });
    srv.post("dm1", "hi");
    const p = start(t, srv, ["run", "--adapter", t.adapter]);
    assert.equal(await exited(p), 2, p.err);
    assert.match(p.err, /cannot read the state file .*EISDIR/);
    assert.equal(srv.created.length, 0, "nothing claimed");
    assert.ok(statSync(t.file).isDirectory(), "left as it was");
    const ls = start(t, srv, ["sessions"]);
    assert.equal(await exited(ls), 2, ls.err);
  } finally { await srv.close(); }
});

// GOAL #1631 gaps 1 and 3 [automapal-orcie-frontend]: the shipped claude and codex adapters name the text their CLI prints
// when another program (a terminal, the desktop app) holds the session, so a held session waits instead of failing.
// The texts are the ones in the real programs (Claude Code 2.1.335, Codex 0.180.0); the fake prints them and exits 1.
// Caveat: read from the binaries' strings, not from a live run. Claude Code's note says it "started a copy", so a real resume
// may succeed on a fork instead of failing; the runner checks sessionBusy only on a failed turn, so that case is not covered here.
const HELD = {
  claude: "note: session S8 is open in another Claude Code process, so this started a copy as 5f0c2e1a. The original conversation is unchanged.",
  codex: "Error: timed out waiting for the thread writer coordination lock; another Codex process may be suspended on this or another host",
};
/** A fake of the shipped CLI `name`, taking that adapter's own args: it resumes after `--resume` (claude) or `resume` (codex). */
function shippedCli(dir, name) {
  const f = join(dir, `fake-${name}.mjs`);
  writeFileSync(f, `#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const dir = ${JSON.stringify(dir)}, name = ${JSON.stringify(name)};
for await (const _ of process.stdin);
const argv = process.argv.slice(2), i = argv.indexOf(name === "claude" ? "--resume" : "resume"), session = i >= 0 ? argv[i + 1] : undefined;
const held = Boolean(session) && existsSync(join(dir, "held.txt"));
appendFileSync(join(dir, "runs.jsonl"), JSON.stringify({ argv, session, held }) + "\\n");
if (held) { process.stderr.write(${JSON.stringify(HELD[name])} + "\\n"); process.exit(1); }
if (name === "claude") console.log(JSON.stringify({ result: "answer", session_id: session }));
else { console.log(JSON.stringify({ type: "thread.started", thread_id: session })); console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "answer" } })); }
`);
  chmodSync(f, 0o755);
  return f;
}
for (const name of ["claude", "codex"]) {
  test(`15. the shipped ${name} adapter waits (waiting_session) while ${name === "claude" ? "another Claude Code" : "the Codex desktop app"} holds the session`, async () => {
    const shipped = JSON.parse(readFileSync(new URL(`./adapters/${name}.json`, import.meta.url), "utf8"));
    validateAdapter(shipped);
    assert.ok(sessionHeld(shipped.sessionBusy, HELD[name]), `${name}.json sessionBusy does not match ${name}'s held-session text`);
    const t = setup(), srv = await fakeServer();
    writeFileSync(join(t.dir, "held.txt"), "");
    srv.post("dm1", "hi");
    const p = start(t, srv, ["run", "--cli", name, "--session", "S8"], { ORCIE_AGENT_CMD: shippedCli(t.dir, name) });
    try {
      await until(() => t.runs().filter((r) => r.held).length >= 2);
      assert.equal(JSON.parse(readFileSync(t.file, "utf8")).pending.dm1.state, "waiting_session", p.err);
      rmSync(join(t.dir, "held.txt"));
      await until(() => srv.replies.length === 1);
    } finally { await p.stop(); await srv.close(); }
    assert.equal(srv.created.length, 1, "one claim from start to reply");
    assert.equal(srv.replies[0].claimId, srv.created[0]);
    assert.ok(t.runs().every((r) => r.session === "S8"), "every try resumed S8");
    assert.ok(srv.working.some((w) => w.waiting === "session"), "the wait was sent as waiting:\"session\"");
  });
}
