#!/usr/bin/env node
// D46 live check: does a real Claude subscription work through the platform's model proxy? It runs the real `claude` CLI on
// this machine with a placeholder key and ANTHROPIC_BASE_URL pointing at a local copy of the server's proxy rules
// (packages/server/src/adapters/model-proxy.ts: path allow-list, model lock, strip then set). The proxy reads the stored
// Claude credential in this process and never prints it, nor any header. Run after `npm run build`, with the owner's consent:
//   node scripts/d46-live-check.mjs [dataDir] [workspace]
// dataDir defaults to the Homebrew install's (~/Library/Application Support/automapal-orcie/default), workspace to "default".
// It makes one small Haiku call on the owner's subscription.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { allowedAnthropic, bodyRefusal, upstreamHeaders, ANTHROPIC_API } from "../packages/server/dist/adapters/model-proxy.js";
import { openFileCredentials } from "../packages/server/dist/adapters/file-credentials.js";

const dataDir = process.argv[2] ?? join(homedir(), "Library/Application Support/automapal-orcie/default");
if (!existsSync(join(dataDir, "credentials"))) { console.error(`no Orcie credentials folder in ${dataDir}`); process.exit(2); }
const credential = openFileCredentials(dataDir, process.argv[3] ?? "default").get("provider", "claude");
if (!credential) { console.error("no Claude credential stored there; sign in to Claude in Orcie first"); process.exit(2); }
const HIRED = "haiku";
const seen = [];
const proxy = createServer(async (req, res) => {
  const path = req.url ?? "";
  const parts = []; for await (const c of req) parts.push(c);
  const body = Buffer.concat(parts);
  const refuse = (why) => { seen.push(`${req.method} ${path.split("?")[0]} refused: ${why}`); res.writeHead(403, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "permission_error", message: why } })); };
  if (!allowedAnthropic(req.method ?? "", path)) return refuse("path not allowed");
  if (req.method === "POST") { const why = bodyRefusal(HIRED, body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)); if (why) return refuse(why); }
  const up = await fetch(`${ANTHROPIC_API}${path}`, { method: req.method, headers: upstreamHeaders(req.headers, credential), ...(req.method === "POST" ? { body } : {}), redirect: "manual" });
  seen.push(`${req.method} ${path.split("?")[0]} -> ${up.status}`);
  res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json" });
  for await (const c of up.body ?? []) res.write(c);
  res.end();
});
proxy.listen(0, "127.0.0.1", () => {
  const home = mkdtempSync(join(tmpdir(), "d46-live-"));
  const env = { PATH: process.env.PATH, HOME: home, ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.address().port}`, ANTHROPIC_API_KEY: "placeholder-not-a-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const cli = spawn("claude", ["-p", "Reply with exactly one word: ok", "--model", HIRED, "--setting-sources", ""], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  cli.stdout.on("data", (d) => { out += d; }); cli.stderr.on("data", (d) => { err += d; });
  const t = setTimeout(() => cli.kill("SIGKILL"), 120_000);
  cli.on("close", (code) => {
    clearTimeout(t); proxy.close(); rmSync(home, { recursive: true, force: true });
    console.log("model calls through the proxy:"); for (const s of seen) console.log(`  ${s}`);
    console.log(`claude exit ${code}; answer: ${JSON.stringify(out.trim().slice(0, 200))}${err.trim() ? `; stderr: ${JSON.stringify(err.trim().slice(0, 300))}` : ""}`);
    console.log(code === 0 && /ok/i.test(out) && seen.some((s) => / -> 200$/.test(s)) ? "D46 LIVE CHECK: PASS" : "D46 LIVE CHECK: FAIL");
    process.exit(code === 0 ? 0 : 1);
  });
});
