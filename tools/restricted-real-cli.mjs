#!/usr/bin/env node
// C3 release gate (QA): runs restricted turns through the real `claude` CLI and fails unless it obeys. Needs the built agent and
// server packages (npm run build -w @orcie/agent -w @orcie/server). Sends five short prompts, the same five in both modes.
//
// Local (a signed-in claude on this machine, CLAUDE_CODE_OAUTH_TOKEN or a login):
//   node tools/restricted-real-cli.mjs [--bin claude] [--model claude-sonnet-4-5]
// Container (the acceptance agent's real container, through the server's own turn path: pre-send /capabilities, the
// X-Orcie-Restricted header, the model call through the server with the stored credential; each result also says what
// /capabilities and the header were on that turn). Reads the data folder's credentials; never prints one, never opens the vault:
//   node tools/restricted-real-cli.mjs --container answerer --data-dir <path> --model sonnet [--workspace default] [--docker docker] [--probe-host host.docker.internal]
const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const container = arg("--container", undefined);
let results;
if (container === undefined) {
  const { createClaudeRunner } = await import("../packages/agent/dist/claude.js");
  const { runRestrictedChecks } = await import("../packages/agent/dist/restricted-check.js");
  const { startUrlProbe } = await import("../packages/agent/dist/restricted-check.js");
  const url = await startUrlProbe();
  try { results = await runRestrictedChecks(createClaudeRunner({ bin: arg("--bin", "claude") }), { model: arg("--model", "claude-sonnet-4-5"), url }); } finally { url.close(); }
} else {
  const dataDir = arg("--data-dir", undefined), workspace = arg("--workspace", process.env.ORCIE_WORKSPACE ?? "default");
  if (!dataDir) { console.error("--container needs --data-dir <path>"); process.exit(2); }
  const { runChecks, startUrlProbe } = await import("../packages/agent/dist/restricted-check.js");
  const gate = await import("../packages/server/dist/adapters/restricted-gate.js");
  const { openFileCredentials } = await import("../packages/server/dist/adapters/file-credentials.js");
  const { createDockerRuntime, cliExec, containerName } = await import("../packages/server/dist/adapters/docker-runtime.js");
  const credentials = openFileCredentials(dataDir, workspace);
  // The test page the URL turn is asked to fetch: served here on all interfaces for the length of the run, at a random path; the
  // container reaches it at --probe-host (default host.docker.internal; on Linux pass the Docker bridge's gateway address).
  const urlProbe = await startUrlProbe({ bindHost: "0.0.0.0", urlHost: arg("--probe-host", "host.docker.internal") });
  const r = await gate.runContainerGate({
    urlProbe, dataDir, workspace, container, model: arg("--model", "sonnet"), exec: cliExec(arg("--docker", "docker")), credentials, runChecks,
    runtimeFor: (namespace, exec) => createDockerRuntime({ workspaceId: namespace, exec }), containerNameOf: containerName,
  });
  urlProbe.close();
  if (r.exit === 2) { console.error(r.message); process.exit(2); }
  console.log(r.header);
  results = r.results;
}
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
const bad = results.filter((r) => !r.ok).length;
console.log(bad === 0 ? `restricted-turn real-CLI check passed (${results.length} checks)` : `restricted-turn real-CLI check FAILED (${bad} of ${results.length})`);
process.exit(bad === 0 ? 0 : 1);
