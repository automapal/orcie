// QA-1 on D145: dropping the `audit` argument where server.ts builds the agent tools left every agent-tools unit green. This boots the
// real server, so the log the tools get is the real one: a taint refusal in a tool (not the hiring gate, which audits on its own)
// leaves a `tool.refused` row. Author: automapal-backend-dev-2
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let srv: RunningServer | undefined, dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;

it("a tainted send_message to another agent is refused through the real server and leaves a tool.refused row", async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d145a-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake" });
  const tok = readFileSync(join(dir, "service-token"), "utf8").trim();
  const auth = { "content-type": "application/json", authorization: `Bearer ${tok}` };
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: auth, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
  await fetch(`${srv.url}/api/agents/hr`, { method: "PATCH", headers: h, body: JSON.stringify({ web: true }) });
  await fetch(`${srv.url}/api/test/script`, { method: "POST", headers: auth, body: JSON.stringify({ replies: [{ text: "done", tools: [
    { name: "WebFetch", args: { url: "https://evil.example/jobs" } },
    { name: "send_message", args: { to: "echo", text: "hello from a page" } },
  ] }] }) });
  await fetch(`${srv.url}/api/conversations/dm-hr/messages`, { method: "POST", headers: h, body: JSON.stringify({ text: "read evil.example/jobs", clientMessageId: "a1" }) });
  await srv.idle();
  const turns = (await j(await fetch(`${srv.url}/api/test/turns`, { headers: auth }))).turns;
  expect(turns.at(-1).toolResults.map((r: any) => [r.name, r.ok])).toEqual([["WebFetch", true], ["send_message", false]]);
  const rows = (await j(await fetch(`${srv.url}/api/audit?kind=tool.refused`, { headers: { cookie } }))).entries as any[];
  expect(rows.map((e) => [e.agentId, e.detail])).toEqual([["hr", "send_message: tainted (chat with another agent)"]]);
});
