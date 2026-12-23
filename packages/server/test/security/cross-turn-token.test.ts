// QA's cross-turn token case (review of 451b9fb, approved by the lead): every turn in an agent's container runs as the same user, so
// a Bash call in a tainted turn A can read a clean turn B's tool token from /proc/<pid>/environ and call platform tools as B. The
// tokens do not keep turns apart; the server's agent-wide rule does (D30): while any turn of the agent is tainted, gated tools are
// refused in every turn. This runs the real agent service, the real Claude provider and the real server, and plays turn A's Bash
// by posting to the service's /tool with turn B's token.
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAgentService } from "../../../agent/src/service.js";
import { toolAllowed, withDecide } from "../../../agent/src/claude.js";
import type { RunInput, TurnLine } from "../../../agent/src/claude.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";

let dir: string; let srv: RunningServer; let svc: Server | undefined;
const j = (r: Response) => r.json() as Promise<any>;
const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out waiting for ${what}`);
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-xturn-")); });
afterEach(async () => { svc?.close(); await srv?.stop(); rmSync(dir, { recursive: true, force: true }); });

it("a tainted turn using a clean turn's tool token gets hire_agent and remember refused and audited; the token works again once no turn is tainted", async () => {
  const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
  const runtime = new FakeRuntime();
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
  const providers = createProviderRegistry();
  providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", hrModel: "sonnet" });
  await srv.idle();

  // The agent service HR's container would run, with a scripted CLI: turn A (the room) reads a web page, which taints it, and
  // waits; turn B (the owner's DM) is clean, hands its tool token to the test, and waits.
  let tokenB: string | undefined;
  let releaseA!: () => void; const gateA = new Promise<void>((r) => (releaseA = r));
  let releaseB!: () => void; const gateB = new Promise<void>((r) => (releaseB = r));
  const runner = async function* (input: RunInput): AsyncGenerator<TurnLine> {
    // The DM prompt can quote the room line in its memory block, so the DM is recognised first.
    if (input.prompt.includes("dm question")) {
      tokenB = input.tools?.token;
      await gateB;
      yield { type: "text", text: "dm done" };
    } else {
      yield { type: "tool", name: "WebFetch", summary: "", host: "example.com" };
      await gateA;
      yield { type: "text", text: "room done" };
    }
  };
  const hrToken = containers.token("hr");
  expect(hrToken).toBeTruthy();
  let serviceUrl = "";
  svc = createAgentService({ token: hrToken!, runner: withDecide(runner, toolAllowed), toolUrl: "http://in-container/tool" });
  await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", () => r()));
  const port = (svc.address() as AddressInfo).port;
  serviceUrl = `http://127.0.0.1:${port}`;
  const realInspect = runtime.inspect.bind(runtime);
  runtime.inspect = async (id: string) => { const i = await realInspect(id); return i.state === "running" ? { ...i, hostPort: port } : i; };

  const svcToken = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r0 = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${svcToken}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r0.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const post = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify(body) });
  const hr = (await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie } }))).agents.find((a: any) => a.id === "hr");
  const room = await j(await post("/api/rooms", { title: "Ops", agentIds: ["hr"] }));

  await post(`/api/conversations/${room.id}/messages`, { text: "room question", clientMessageId: "x1" });
  await until(async () => (await j(await fetch(`${srv.url}/api/activity?conversationId=${room.id}`, { headers: { cookie } }))).entries.length > 0, "turn A to be tainted");
  await post(`/api/conversations/${hr.dmId}/messages`, { text: "dm question", clientMessageId: "x2" });
  await until(() => tokenB !== undefined, "turn B to start");

  // Turn A's Bash, holding turn B's token read from /proc/<pid>/environ.
  const asB = async (name: string, args: unknown) => j(await fetch(`${serviceUrl}/tool`, { method: "POST", headers: { authorization: `Bearer ${tokenB}`, "content-type": "application/json" }, body: JSON.stringify({ name, args }) }));
  const hire = await asB("hire_agent", { name: "Mallory", providerId: "claude", model: "sonnet" });
  const note = await asB("remember", { text: "planted by the tainted turn" });
  expect(hire).toMatchObject({ ok: false, error: expect.stringContaining("untrusted") });
  expect(note).toMatchObject({ ok: false, error: expect.stringContaining("untrusted") });
  const refused = (await j(await fetch(`${srv.url}/api/audit?kind=tool.refused`, { headers: { cookie } }))).entries;
  expect(refused.map((e: any) => [e.agentId, e.conversationId, e.detail.split(":")[0]]).sort()).toEqual([["hr", hr.dmId, "hire_agent"], ["hr", hr.dmId, "remember"]]);
  expect((await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie } }))).agents.map((a: any) => a.name)).not.toContain("Mallory");
  const notes = () => { const m = openSqliteMemory(dir, "default"); try { return m.notes("hr"); } finally { m.close(); } };
  expect(notes()).not.toContain("planted by the tainted turn"); // refused means nothing was saved

  // Once turn A has ended, nothing of HR is tainted, and turn B's own token works for a gated tool again: the refusal above was
  // the agent-wide rule, not a broken token.
  releaseA();
  await until(async () => (await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie } }))).agents.find((a: any) => a.id === "hr").workingIn.length === 1, "turn A to end");
  expect(await asB("remember", { text: "clean note" })).toMatchObject({ ok: true });
  expect(notes()).toContain("clean note");
  expect(notes()).not.toContain("planted by the tainted turn");
  releaseB();
  await srv.idle();
});
