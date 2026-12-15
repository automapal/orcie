// The Gemini agent image's entry point (D103): the same agent service as main.ts, with the Gemini runner. Its tool rule comes with
// the runner (geminiToolAllowed); the service has no default. Chosen by the image's CMD, not by an environment variable, so
// nothing at run time can switch a Gemini container to Claude's rules or back.
import "./host-block.js"; // D121: first, so nothing starts before the host block is in place
import { chmodSync, mkdirSync } from "node:fs";
import { createAgentService } from "./service.js";
import { createGeminiRunner } from "./gemini.js";
import { containerVaultKill, sweep, underDockerInit } from "./sweep.js";

const token = process.env["AGENT_TOKEN"] ?? "";
if (token.length < 16) { console.error("AGENT_TOKEN missing or too short"); process.exit(1); }
const port = Number(process.env["AGENT_PORT"] ?? 7000);
const reaper = process.env["ORCIE_EXEC_REAPER"];
if (!reaper) { console.error("ORCIE_EXEC_REAPER missing: exec would have no process reaper"); process.exit(1); }
// Gemini's state (sessions) lives in the agent's storage; the runner rewrites its settings before every turn.
const geminiHome = "/data/.gemini-home";
mkdirSync(geminiHome, { recursive: true });
chmodSync(geminiHome, 0o700);
const runner = createGeminiRunner({ cwd: "/data", geminiHome, reaper });
const server = createAgentService({ toolUrl: `http://127.0.0.1:${port}/tool`, token, port, runner, ...(underDockerInit() ? { sweep, vaultKill: containerVaultKill } : {}) });
server.listen(port, "0.0.0.0", () => console.log(`agent service (gemini) on ${port}`)); // reachable only through the loopback-published port
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => server.close(() => process.exit(0)));
