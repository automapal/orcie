// Tests for tools/orcie-external.mjs `run --session` and `sessions` (byo-agents §9.1, and the held session of §9.7), against an
// in-process fake /x/v1 and a fake CLI that records its argv, its stdin and whether its environment holds the token.
// node --test tools/orcie-external.test.mjs   [automapal-orcie-be-2]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateAdapter } from "./orcie-external.mjs";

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
async function fakeServer(convs = ["dm1", "room1"]) {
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
      if (Object.keys(body).some((k) => !["conversationId", "on", "claimId"].includes(k))) return out(400, { code: "bad_body" });
      if (body.claimId) {
        const cl = s.claims.get(body.claimId);
        if (!cl || cl.state !== "open") return out(404, { code: "not_found" });
        if (!body.on) s.claims.delete(body.claimId);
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

/** A fake CLI (claude-json output): records one JSON line per run, holds the turn 300 ms so overlapping turns show, and answers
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
await new Promise((r) => setTimeout(r, 300));
rec({});
// rotate.txt: answer with a new session id even when resuming (a CLI that forks the session on resume).
const rotate = existsSync(join(dir, "rotate.txt"));
console.log(JSON.stringify({ result: "answer", session_id: (!rotate && session) || "fresh" + Math.random().toString(36).slice(2, 10) }));
`);
  chmodSync(f, 0o755);
  const adapter = join(dir, "adapter.json");
  writeFileSync(adapter, JSON.stringify({ version: 1, cmd: f, output: "claude-json", args: [], resumeArgs: ["--resume", "{session}"], sessionBusy: ["session is in use"] }));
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
  assert.ok(srv.working.every((w) => Object.keys(w).every((k) => ["conversationId", "on", "claimId"].includes(k))), "only the body today's server takes");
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
