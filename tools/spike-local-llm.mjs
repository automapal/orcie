#!/usr/bin/env node
// #558 slice 0 spike: does Claude Code work against a local server's /v1/messages with one tool call?
// Usage: node tools/spike-local-llm.mjs [--base http://127.0.0.1:11434] [--model qwen2.5:7b] [--ctx 32768] [--pull]
// Needs: the server running (Ollama or vLLM) and `claude` on PATH. Prints versions, the context asked for, every request
// body key / content block type / beta the CLI sent that Orcie's proxy (BODY_KEYS, BLOCK_TYPES, CLIENT_BETAS) would refuse,
// and whether the one tool call (Bash: echo) happened. Writes nothing outside a temp dir. Author: [automapal-orcie-be]
import http from "node:http";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg("--base", "http://127.0.0.1:11434").replace(/\/+$/, "");
const MODEL = arg("--model", "qwen2.5:7b");
const CTX = Number(arg("--ctx", "32768"));
// The CLI rejects a name like qwen2.5:7b, so it gets a Claude-looking alias and the capture proxy rewrites body.model to MODEL upstream.
const ALIAS = "claude-sonnet-4-5";

// The proxy's own lists, read from source so the spike can't drift from them.
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../packages/server/src/adapters/model-proxy.ts"), "utf8");
const list = (name) => { const m = new RegExp(`export const ${name}: readonly string\\[\\] = \\[([\\s\\S]*?)\\];`).exec(src); return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : []; };
const BODY_KEYS = list("BODY_KEYS"), BLOCK_TYPES = list("BLOCK_TYPES"), BETAS = list("CLIENT_BETAS");
console.log(`proxy lists: ${BODY_KEYS.length} body keys, ${BLOCK_TYPES.length} block types, ${BETAS.length} betas`);

const run = (c, a) => { try { return execFileSync(c, a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); } catch (e) { return `unavailable (${String(e.message).split("\n")[0]})`; } };
console.log("claude:", run("claude", ["--version"]));
const get = async (p) => { try { const r = await fetch(BASE + p); return r.ok ? await r.json() : `HTTP ${r.status}`; } catch (e) { return `unreachable (${e.message})`; } };
// Ollama is whatever answers /api/version with a version, on any port (or --ollama).
const apiVersion = await get("/api/version");
const ollama = process.argv.includes("--ollama") || (typeof apiVersion === "object" && typeof apiVersion?.version === "string");
if (ollama) { console.log("ollama:", run("ollama", ["--version"])); console.log("ollama /api/version:", JSON.stringify(apiVersion)); if (process.argv.includes("--pull")) console.log(run("ollama", ["pull", MODEL])); }
else console.log("/version:", JSON.stringify(await get("/version")));
const models = await get("/v1/models");
console.log("/v1/models:", typeof models === "string" ? models : (models.data ?? []).map((m) => m.id).join(", "));
if (ollama) { const sh = spawnSync("ollama", ["show", MODEL], { encoding: "utf8" }); console.log(`ollama show ${MODEL}:\n${(sh.stdout || sh.stderr || "").trim()}`); }
console.log(`context asked for: ${CTX} (Ollama: set OLLAMA_CONTEXT_LENGTH=${CTX} on the server; the default 4096 truncates Claude Code's prompt and breaks tool calls)`);

// A capture proxy between the CLI and the server: records what the CLI sends and what comes back.
const seen = { keys: new Set(), blocks: new Set(), betas: new Set(), reqs: 0, tools: new Set(), toolUses: 0, statuses: [] };
const walkBlocks = (o) => { if (Array.isArray(o)) o.forEach(walkBlocks); else if (o && typeof o === "object") { if (typeof o.type === "string" && ("text" in o || "id" in o || "tool_use_id" in o || "source" in o || "thinking" in o || "name" in o)) seen.blocks.add(o.type); for (const v of Object.values(o)) if (v && typeof v === "object") walkBlocks(v); } };
const srv = http.createServer((req, res) => {
  const chunks = []; req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    let body = Buffer.concat(chunks);
    if (req.method === "POST" && req.url.startsWith("/v1/messages") && body.length) {
      seen.reqs++;
      try {
        const j = JSON.parse(body.toString()); j.model = MODEL; body = Buffer.from(JSON.stringify(j)); Object.keys(j).forEach((k) => seen.keys.add(k)); walkBlocks(j.messages); walkBlocks(j.system);
        for (const t of j.tools ?? []) seen.tools.add(t.name);
        for (const b of String(req.headers["anthropic-beta"] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) seen.betas.add(b);
      } catch { /* not json */ }
    }
    const h = { ...req.headers, host: new URL(BASE).host }; delete h["content-length"];
    try {
      const up = await fetch(BASE + req.url, { method: req.method, headers: h, ...(body.length ? { body } : {}), redirect: "manual" });
      seen.statuses.push(`${req.method} ${req.url.split("?")[0]} ${up.status}`);
      res.writeHead(up.status, Object.fromEntries([...up.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding"].includes(k))));
      const reader = up.body.getReader(); let tail = "";
      for (;;) { const { done, value } = await reader.read(); if (done) break; tail = (tail + Buffer.from(value).toString()).slice(-4000); if (/"type":\s*"tool_use"/.test(tail)) seen.toolUses = Math.max(seen.toolUses, 1); res.write(value); }
      res.end();
    } catch (e) { seen.statuses.push(`${req.method} ${req.url} failed: ${e.message}`); res.writeHead(502); res.end(String(e.message)); }
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const port = srv.address().port;

const dir = mkdtempSync(join(tmpdir(), "spike-local-"));
const prompt = "Use the Bash tool to run exactly `echo spike-ok-42` and then tell me what it printed.";
const t0 = Date.now();
const r = spawnSync("claude", ["-p", prompt, "--model", ALIAS, "--allowedTools", "Bash", "--output-format", "stream-json", "--verbose", "--max-turns", "4"], {
  cwd: dir, encoding: "utf8", timeout: 600_000,
  env: { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_AUTH_TOKEN: "spike", ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: ALIAS, ANTHROPIC_SMALL_FAST_MODEL: ALIAS, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1" },
});
srv.close();
const out = (r.stdout ?? "");
const ranBash = /"name":\s*"Bash"/.test(out), gotEcho = out.includes("spike-ok-42");
const refusedKeys = [...seen.keys].filter((k) => !BODY_KEYS.includes(k)), refusedBlocks = [...seen.blocks].filter((b) => !BLOCK_TYPES.includes(b)), refusedBetas = [...seen.betas].filter((b) => !BETAS.includes(b));
console.log("\n=== result ===");
console.log(`claude exit ${r.status}${r.error ? ` (${r.error.message})` : ""} in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${seen.reqs} /v1/messages calls`);
console.log("upstream:", seen.statuses.join("; "));
console.log("body keys sent:", [...seen.keys].sort().join(", "));
console.log("BODY_KEYS refusals:", refusedKeys.length ? refusedKeys.join(", ") : "none");
console.log("content block types sent:", [...seen.blocks].sort().join(", "), "| BLOCK_TYPES refusals:", refusedBlocks.length ? refusedBlocks.join(", ") : "none");
console.log("anthropic-beta sent:", [...seen.betas].sort().join(", ") || "(none)", "| CLIENT_BETAS refusals:", refusedBetas.length ? refusedBetas.join(", ") : "none");
console.log("tools offered:", [...seen.tools].sort().join(", "));
console.log(`model replied with a tool_use: ${seen.toolUses > 0}; CLI ran Bash: ${ranBash}; echo output seen: ${gotEcho}`);
if (r.stderr?.trim()) console.log("claude stderr (tail):", r.stderr.trim().slice(-800));
console.log(`VERDICT: ${r.status === 0 && ranBash && gotEcho ? "PASS" : "FAIL"}`);
process.exit(r.status === 0 && ranBash && gotEcho ? 0 : 1);
