import "./host-block.js"; // D121: first, so nothing starts before the host block is in place
import { createAgentService } from "./service.js";
import { createClaudeRunner } from "./claude.js";
import { createDshRunner } from "./dsh.js";
import { containerVaultKill, sweep, underDockerInit } from "./sweep.js";

const token = process.env["AGENT_TOKEN"] ?? "";
if (token.length < 16) { console.error("AGENT_TOKEN missing or too short"); process.exit(1); }
const port = Number(process.env["AGENT_PORT"] ?? 7000);
// The sweep runs only when this service is the container's main process under Docker's init (D39 rule 3).
// D150: a `deepseek` agent's turn names the `dsh` runtime; every other provider keeps the Claude Code runner.
const server = createAgentService({ toolUrl: `http://127.0.0.1:${port}/tool`, token, port, runner: createClaudeRunner({ cwd: "/data" }), runners: { dsh: createDshRunner({ cwd: "/data" }) }, ...(underDockerInit() ? { sweep, vaultKill: containerVaultKill } : {}) });
server.listen(port, "0.0.0.0", () => console.log(`agent service on ${port}`)); // reachable only through the loopback-published port
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => server.close(() => process.exit(0)));
