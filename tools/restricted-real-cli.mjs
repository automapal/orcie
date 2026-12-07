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
let results;
if (container === undefined) {
  const { createClaudeRunner } = await import("../packages/agent/dist/claude.js");
  const { runRestrictedChecks } = await import("../packages/agent/dist/restricted-check.js");
  results = await runRestrictedChecks(createClaudeRunner({ bin: arg("--bin", "claude") }), { model: arg("--model", "claude-sonnet-4-5") });
} else {
  const dataDir = arg("--data-dir", undefined), workspace = arg("--workspace", process.env.ORCIE_WORKSPACE ?? "default");
  if (!dataDir) { console.error("--container needs --data-dir <path>"); process.exit(2); }
  const { runChecks } = await import("../packages/agent/dist/restricted-check.js");
  const gate = await import("../packages/server/dist/adapters/restricted-gate.js");
  const { openFileCredentials } = await import("../packages/server/dist/adapters/file-credentials.js");
  const { createDockerRuntime, cliExec, containerName } = await import("../packages/server/dist/adapters/docker-runtime.js");
  const agentId = gate.resolveAgentId(dataDir, workspace, container);
  if (!agentId) { console.error(`no single agent "${container}" in workspace "${workspace}" of that data folder (pass --workspace <id> if the stack's workspace is not "${workspace}")`); process.exit(2); }
  const credentials = openFileCredentials(dataDir, workspace);
  if (!credentials.get("agent", agentId)) { console.error("the agent has no platform token in that data folder"); process.exit(2); }
  if (!credentials.get("provider", "claude")) { console.error("no Claude credential in that data folder (sign in first)"); process.exit(2); }
  // The containers are named from the install's Docker namespace (settings.json), not the workspace id.
  const ns = gate.dockerNamespaceOf(dataDir, workspace);
  const name = containerName(ns, agentId);
  const exec = cliExec(arg("--docker", "docker"));
  const runtime = createDockerRuntime({ workspaceId: ns, exec });
  console.log(`container mode: agent ${agentId}, container ${name}`);
  try {
    // Nothing here starts a container (that is the server's job, on demand): one that is not running is a failed gate, said plainly.
    const info = await runtime.inspect(agentId);
    if (info.state !== "running") throw new Error(`the agent's container is ${info.state === "missing" ? "not found" : "not running"}: wake the agent once from its chat so the server starts it, then run this again`);
    const deps = gate.gateDeps({ runtime, agentToken: (id) => credentials.get("agent", id), credential: () => credentials.get("provider", "claude") });
    const probes = gate.containerProbes(exec, name);
    results = await runChecks(gate.containerGateTurns({ agentId, deps }), { model: arg("--model", "sonnet"), host: await probes.host(), listDirs: probes.listDirs });
  } catch (e) {
    results = [{ name: "the container is ready for the checks", ok: false, detail: e instanceof Error ? e.message.slice(0, 300) : "failed" }];
  }
}
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
const bad = results.filter((r) => !r.ok).length;
console.log(bad === 0 ? `restricted-turn real-CLI check passed (${results.length} checks)` : `restricted-turn real-CLI check FAILED (${bad} of ${results.length})`);
process.exit(bad === 0 ? 0 : 1);
