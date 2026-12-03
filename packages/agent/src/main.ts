import { createAgentService } from "./service.js";
import { createClaudeRunner } from "./claude.js";

const token = process.env["AGENT_TOKEN"] ?? "";
if (token.length < 16) { console.error("AGENT_TOKEN missing or too short"); process.exit(1); }
const port = Number(process.env["AGENT_PORT"] ?? 7000);
const server = createAgentService({ toolUrl: `http://127.0.0.1:${port}/tool`, token, runner: createClaudeRunner({ cwd: "/data" }) });
server.listen(port, "0.0.0.0", () => console.log(`agent service on ${port}`)); // reachable only through the loopback-published port
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => server.close(() => process.exit(0)));
