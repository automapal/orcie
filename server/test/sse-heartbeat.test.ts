import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";

const dir = mkdtempSync(`${tmpdir()}/orcie-sse-`), UI = await freeBase(); let p: ChildProcess, TOKEN = "";
before(async () => { p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: `${dir}/t.db`, ORCIE_SECRET_FILE: `${dir}/secret`, ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_SSE_PING_MS: "150" }, stdio: "ignore" });
  await waitUp(`http://127.0.0.1:${UI}/healthz`); for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim(); });
after(() => p.kill());
const hdr = () => ({ authorization: `Bearer ${TOKEN}`, origin: `http://127.0.0.1:${UI}` });

test("the event stream carries a data ping event (and still the comment ping)", async () => {
  const ac = new AbortController(), r = await fetch(`http://127.0.0.1:${UI}/api/events`, { headers: hdr(), signal: ac.signal }); assert.equal(r.status, 200);
  const rd = r.body!.getReader(), dec = new TextDecoder(); let buf = ""; const end = Date.now() + 5000;
  while (Date.now() < end && !/data: \{"type":"ping"\}/.test(buf)) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value); }
  ac.abort(); assert.match(buf, /: ping/); assert.match(buf, /data: \{"type":"ping"\}/);
});
test("sending a message answers with the stored message (seq, text, sender) for immediate display", async () => {
  const c = await fetch(`http://127.0.0.1:${UI}/api/rooms`, { method: "POST", headers: { ...hdr(), "content-type": "application/json" }, body: JSON.stringify({ title: "sse", members: [] }) });
  const id = ((await c.json()) as any).id ?? "room:sse";
  const r = await fetch(`http://127.0.0.1:${UI}/api/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", headers: { ...hdr(), "content-type": "application/json" }, body: JSON.stringify({ text: "hello" }) });
  assert.equal(r.status, 202); const m = (await r.json()) as any; assert.equal(m.text, "hello"); assert.equal(typeof m.seq, "number");
});
