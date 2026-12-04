import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";

const dir = mkdtempSync(`${tmpdir()}/orcie-cdeliver-`), UI = await freeBase(), O = `http://127.0.0.1:${UI}`, HP = UI + 3000;
let srv: ChildProcess, harness: Server, TOKEN = ""; const sends: any[] = [];
before(async () => {
  mkdirSync(`${dir}/bin`); writeFileSync(`${dir}/bin/docker`, `#!/bin/sh\nif [ "$1" = "port" ]; then echo "0.0.0.0:${HP}"; fi\nexit 0\n`); chmodSync(`${dir}/bin/docker`, 0o755);
  harness = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { if (req.url === "/send") { const j = JSON.parse(b || "{}"); sends.push(j); res.writeHead(200, { "content-type": "application/x-ndjson" }); res.end(JSON.stringify({ kind: "done", reply: `got: ${String(j.text).slice(-40)}` }) + "\n"); } else { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); } }); });
  await new Promise<void>((r) => harness.listen(HP, "127.0.0.1", () => r()));
  writeFileSync(`${dir}/a.json`, JSON.stringify({ alice: { name: "alice", model: "m", container: "fake-alice", port: HP, created: new Date().toISOString() } }));
  writeFileSync(`${dir}/s.json`, JSON.stringify({ "dm:alice": { id: "dm:alice", kind: "dm", title: "alice", members: ["alice"], messages: [], cursor: {} } }));
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: `${dir}/t.db`, ORCIE_SECRET_FILE: `${dir}/secret`, ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: "owner@test.invalid" }, stdio: "ignore" });
  await waitUp(`${O}/healthz`); for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim();
});
after(() => { srv?.kill(); harness?.close(); });
const api = (path: string, method = "GET", body?: unknown) => fetch(`${O}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
const until = async <T>(f: () => Promise<T | null>, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 150)); } };

test("container agent: a reply inside a thread is answered in that thread; a top-level message is answered at top level; no turn throws", async () => {
  const dm = "dm:alice";
  const top = await (await api(`/api/conversations/${encodeURIComponent(dm)}/messages`, "POST", { text: "first question" })).json() as any; assert.ok(top.seq, JSON.stringify(top));
  const a1 = await until(async () => { const c = await (await api(`/api/conversations/${encodeURIComponent(dm)}`)).json() as any; return c.messages.find((m: any) => m.from === "alice" && m.seq > top.seq) ?? null; });
  assert.equal(a1.parentId, undefined, "answer to a top-level message stays top-level");
  const r = await (await api(`/api/conversations/${encodeURIComponent(dm)}/messages`, "POST", { text: "follow-up in thread", parentId: a1.seq })).json() as any; assert.equal(r.parentId, a1.seq);
  const a2 = await until(async () => { const c = await (await api(`/api/conversations/${encodeURIComponent(dm)}`)).json() as any; return c.messages.find((m: any) => m.from === "alice" && m.seq > r.seq) ?? null; });
  assert.equal(a2.parentId, a1.seq, "the answer lands in the thread of the message it answers"); assert.match(a2.text, /follow-up in thread/);
  assert.match(sends.at(-1).text, /reply in a thread to message #\d+ from .*untrusted/s, "the agent sees the parent, labelled untrusted");
});
