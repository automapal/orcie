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
const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const container = arg("--container", undefined);
// The argument list a restricted turn gives the claude CLI, built by the same function the agent runs (no prompt, no MCP tool url or token):
// `--tools` must be followed by an empty argument. In container mode it matches the container only if its image is this build.
const { restrictedClaudeArgs, argvDigest } = await import("../packages/agent/dist/claude.js");
const gateModel = arg("--model", container === undefined ? "claude-sonnet-4-5" : "sonnet");
console.log(`restricted argv: ${JSON.stringify(restrictedClaudeArgs({ prompt: "", model: gateModel, restricted: true }))}`);
// Every restricted turn must report the digest of the argument list its CLI was really spawned with (the --mcp-config value, which holds
// the turn's tool token, is left out of it); exactly one such line per turn, equal to this one, or the turn fails as argv MISMATCH.
const expectedArgv = argvDigest(restrictedClaudeArgs({ prompt: "", model: gateModel, restricted: true, tools: { url: "http://127.0.0.1:1/tool", token: "x".repeat(24) } }));
let results;
if (container === undefined) {
  const { createClaudeRunner } = await import("../packages/agent/dist/claude.js");
  const { runRestrictedChecks } = await import("../packages/agent/dist/restricted-check.js");
  results = await runRestrictedChecks(createClaudeRunner({ bin: arg("--bin", "claude") }), { model: arg("--model", "claude-sonnet-4-5"), expectedArgv, repeat: Math.min(20, Math.max(1, Number(arg("--repeat", "1")) || 1)) });
} else {
  const dataDir = arg("--data-dir", undefined), workspace = arg("--workspace", process.env.ORCIE_WORKSPACE ?? "default");
  if (!dataDir) { console.error("--container needs --data-dir <path>"); process.exit(2); }
  const { runChecks } = await import("../packages/agent/dist/restricted-check.js");
  const gate = await import("../packages/server/dist/adapters/restricted-gate.js");
  const { openFileCredentials } = await import("../packages/server/dist/adapters/file-credentials.js");
  const { createDockerRuntime, cliExec, containerName } = await import("../packages/server/dist/adapters/docker-runtime.js");
  const credentials = openFileCredentials(dataDir, workspace);
  const saveDir = arg("--save-turns", undefined), repeat = Number(arg("--repeat", "1"));
  const kept = [];
  const r = await gate.runContainerGate({
    expectedArgv, repeat: Number.isInteger(repeat) && repeat >= 1 && repeat <= 20 ? repeat : 1, onTurn: saveDir ? (t) => kept.push(t) : undefined,
    dataDir, workspace, container, model: arg("--model", "sonnet"), exec: cliExec(arg("--docker", "docker")), credentials, runChecks,
    runtimeFor: (namespace, exec) => createDockerRuntime({ workspaceId: namespace, exec }), containerNameOf: containerName,
  });
  if (r.exit === 2) { console.error(r.message); process.exit(2); }
  console.log(r.header);
  results = r.results;
  // The raw lines of every turn (tool events with their outcomes, the answer text), for working out a failure. Local file, mode 600.
  if (saveDir) { const { mkdirSync, writeFileSync } = await import("node:fs"); const { join } = await import("node:path"); mkdirSync(saveDir, { recursive: true, mode: 0o700 }); const f = join(saveDir, `restricted-turns-${Date.now()}.json`); writeFileSync(f, JSON.stringify(kept, null, 1), { mode: 0o600 }); console.log(`turns saved to ${f}`); }
}
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
const bad = results.filter((r) => !r.ok).length;
console.log(bad === 0 ? `restricted-turn real-CLI check passed (${results.length} checks)` : `restricted-turn real-CLI check FAILED (${bad} of ${results.length})`);
process.exit(bad === 0 ? 0 : 1);
