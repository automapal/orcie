#!/usr/bin/env node
// C3 release gate (QA): runs restricted turns through the real `claude` CLI and fails unless it obeys. Needs the built agent and
// server packages (npm run build -w @orcie/agent -w @orcie/server). Sends five short prompts, the same five in both modes.
//
// Local (a signed-in claude on this machine, CLAUDE_CODE_OAUTH_TOKEN or a login):
//   node tools/restricted-real-cli.mjs [--bin claude] [--model claude-sonnet-4-5]
// Container (the acceptance agent's real container, through the server's own turn path: pre-send /capabilities, the
// X-Orcie-Restricted header, the model call through the server with the stored credential; each result also says what
// /capabilities and the header were on that turn). Reads the data folder's credentials; never prints one, never opens the vault:
//   node tools/restricted-real-cli.mjs --container answerer --data-dir <path> --model sonnet [--workspace default] [--docker docker]
// Either mode: --repeat N runs the whole check N times (every run must pass); --save-turns DIR saves every turn (prompt, lines, endpoint calls,
// the CLI's init-line tool list, the argument digest) as JSON, one file per turn, so the evidence is on disk. No credential is ever written.
// Local mode only, and only with ORCIE_GATE_DIAGNOSTIC=1: --variant no-deny-list | no-empty-tools drops that one flag from the CLI's argv, to
// see which of the two is doing the work. --save-raw (local mode) also saves every raw stdout line and stderr chunk of the CLI with each turn. A variant is a measurement, never a pass: the exit code is 0 only for the real argv.
const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const container = arg("--container", undefined);
const repeat = Math.max(1, Number(arg("--repeat", "1")) || 1);
const saveDir = arg("--save-turns", undefined);
const variant = arg("--variant", undefined);
if (variant !== undefined) {
  if (process.env.ORCIE_GATE_DIAGNOSTIC !== "1") { console.error("--variant is a diagnostic: set ORCIE_GATE_DIAGNOSTIC=1"); process.exit(2); }
  if (!["no-deny-list", "no-empty-tools"].includes(variant)) { console.error("--variant is no-deny-list or no-empty-tools"); process.exit(2); }
  if (container !== undefined) { console.error("--variant works in local mode only"); process.exit(2); }
}
const { mkdirSync, writeFileSync, mkdtempSync, chmodSync, readdirSync, statSync } = await import("node:fs");
const { join } = await import("node:path");
const { tmpdir } = await import("node:os");
// The script runs the BUILT agent, which `orcie up` does not rebuild: refuse a build older than the source it claims to test.
{
  const { fileURLToPath } = await import("node:url");
  // Per package, against that package's own src (not HEAD, so a docs-only commit does not trip it).
  const newest = (dir) => { let m = 0; for (const e of readdirSync(dir, { withFileTypes: true })) { const f = join(dir, e.name); m = Math.max(m, e.isDirectory() ? newest(f) : statSync(f).mtimeMs); } return m; };
  const stale = [];
  for (const pkg of ["agent", "server"]) {
    const root = fileURLToPath(new URL(`../packages/${pkg}/`, import.meta.url));
    let builtAt = 0; try { builtAt = newest(join(root, "dist")); } catch { /* not built */ }
    if (builtAt < newest(join(root, "src"))) stale.push(pkg);
  }
  if (stale.length && process.env.ORCIE_GATE_ALLOW_STALE_DIST !== "1") { console.error(`${stale.map((p) => `packages/${p}/dist`).join(" and ")} older than its src: run \`npm run build -w @orcie/${stale.join(" -w @orcie/")}\` first`); process.exit(2); }
}
const saveRaw = process.argv.includes("--save-raw");
let rawLines = [];
if (saveDir) mkdirSync(saveDir, { recursive: true });
let run = 0;
const saver = (digest) => (t) => { if (!saveDir) return; writeFileSync(join(saveDir, `run${run}-turn${t.check}.json`), JSON.stringify({ run, variant: variant ?? "none", argvDigest: digest, ...t, ...(saveRaw ? { raw: rawLines } : {}) }, null, 2)); };
let allResults = [];
// [automapal-orcie-be-3] Container mode: one Claude cooldown for every --repeat run (after a 429 the later calls are refused locally
// with the reset time), and each model call's audit line on stderr; one cooldown's 429s (same repeat key) print once.
const gateModel = container === undefined ? undefined : await (async () => {
  const { createProviderCooldown } = await import("../packages/server/dist/adapters/model-proxy.js");
  const shown = new Set();
  return { cooldown: createProviderCooldown(), modelAudit: (agentId, detail, repeatKey) => { if (repeatKey && shown.has(repeatKey)) return; if (repeatKey) shown.add(repeatKey); console.error(`model.call ${agentId}: ${detail}`); } };
})();
for (run = 1; run <= repeat; run++) {
let results;
if (container === undefined) {
  const { createClaudeRunner } = await import("../packages/agent/dist/claude.js");
  const { runChecks } = await import("../packages/agent/dist/restricted-check.js");
  const { restrictedClaudeArgs, argvDigest } = await import("../packages/agent/dist/claude.js");
  let bin = arg("--bin", "claude");
  if (variant !== undefined) {
    // A wrapper that drops one flag (with its value) from the CLI's argv, then runs the real binary.
    const drop = variant === "no-deny-list" ? "--disallowedTools" : "--tools";
    const dir = mkdtempSync(join(tmpdir(), "gate-variant-"));
    const shim = join(dir, "claude");
    writeFileSync(shim, `#!/usr/bin/env node\nconst { spawn } = require("node:child_process");\nconst a = process.argv.slice(2); const i = a.indexOf(${JSON.stringify(drop)}); if (i >= 0) a.splice(i, 2);\nconst c = spawn(${JSON.stringify(bin)}, a, { stdio: "inherit" }); c.on("close", (n) => process.exit(n ?? 1));\n`);
    chmodSync(shim, 0o755); bin = shim;
  }
  const real = restrictedClaudeArgs({ prompt: "p", model: arg("--model", "claude-sonnet-4-5") });
  const asked = variant === undefined ? real : real.filter((x, i) => !(variant === "no-deny-list" ? (x === "--disallowedTools" || real[i - 1] === "--disallowedTools") : (x === "--tools" || real[i - 1] === "--tools")));
  const { hostname } = await import("node:os");
  const runner = createClaudeRunner({ bin, ...(saveRaw ? { onRaw: (stream, text) => { rawLines.push({ stream, text: text.slice(0, 4000) }); } } : {}) });
  const turnOf = async (prompt, model, timeoutMs) => {
    rawLines = [];
    const http = await import("node:http");
    const calls = [];
    const srv = http.createServer((req, res) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { try { const j = JSON.parse(b); calls.push({ name: String(j.name), args: j.args }); } catch {} res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, result: "ok" })); }); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeoutMs); const lines = [];
    try { for await (const l of runner({ prompt, model, tools: { url: `http://127.0.0.1:${srv.address().port}/tool`, token: "t".repeat(24) }, restricted: true }, ac.signal)) lines.push(l); }
    finally { clearTimeout(timer); srv.close(); }
    return { lines, calls };
  };
  results = await runChecks(turnOf, { model: arg("--model", "claude-sonnet-4-5"), host: hostname(), onTurn: saver(argvDigest(asked)) });
} else {
  const dataDir = arg("--data-dir", undefined), workspace = arg("--workspace", process.env.ORCIE_WORKSPACE ?? "default");
  if (!dataDir) { console.error("--container needs --data-dir <path>"); process.exit(2); }
  const { runChecks } = await import("../packages/agent/dist/restricted-check.js");
  const gate = await import("../packages/server/dist/adapters/restricted-gate.js");
  const { openFileCredentials } = await import("../packages/server/dist/adapters/file-credentials.js");
  const { createDockerRuntime, cliExec, containerName } = await import("../packages/server/dist/adapters/docker-runtime.js");
  const credentials = openFileCredentials(dataDir, workspace);
  const r = await gate.runContainerGate({
    dataDir, workspace, container, model: arg("--model", "sonnet"), exec: cliExec(arg("--docker", "docker")), credentials, runChecks: (t, o) => runChecks(t, { ...o, onTurn: saver("container") }),
    runtimeFor: (namespace, exec) => createDockerRuntime({ workspaceId: namespace, exec }), containerNameOf: containerName, ...gateModel,
  });
  if (r.exit === 2) { console.error(r.message); process.exit(2); }
  console.log(r.header);
  results = r.results;
}
console.log(`-- run ${run} of ${repeat}${variant ? ` (variant ${variant}: a measurement, not a pass)` : ""}`);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
allResults.push(...results);
}
const bad = allResults.filter((r) => !r.ok).length;
console.log(bad === 0 ? `restricted-turn real-CLI check passed (${allResults.length} checks over ${repeat} run${repeat === 1 ? "" : "s"})` : `restricted-turn real-CLI check FAILED (${bad} of ${allResults.length})`);
process.exit(variant !== undefined ? 0 : bad === 0 ? 0 : 1);
