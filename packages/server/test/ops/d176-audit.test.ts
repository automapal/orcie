// #176 acceptance audit (Q180, Linux server install): on an Ubuntu `setup --server` box, HR's container was Up, yet every turn
// said "HR could not answer", the Resources dialog said "The limits could not be read", and the doctor said "no problems".
// One test per criterion:
//   (1) an agent whose container is Up answers turns (no "could not answer"): the turn goes to the engine's loopback port with the
//       agent's token and its reply comes back; an Up container that won't take the connection fails with a named cause instead;
//   (2) the limits read works on a Linux server install or names its cause: GET /api/resources answers a size the page accepts
//       when `docker info` fails or reads 0/NaN (the machine's size, clamped);
//   (3) the doctor reports the failure instead of "no problems": GET /api/doctor probes each running container the way a turn
//       does and fails the agents-reach row, naming the agent and the cause, with a restart offered.
// A met criterion is a plain `it`; a gap is `it.fails` with the reason. Test only. The box's own root cause was never confirmed
// (its `sudo orcie doctor --report` never came back): this audits what the server does in each of those states.
// Author: [automapal-orcie-be-4]
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DoctorBody } from "@orcie/contract";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createAgentContainers, type AgentContainers } from "../../src/domain/agent-containers.js";
import type { ContainerRuntime, ContainerSpec } from "../../src/ports.js";

const TOKEN = "agent-token-1234567890";
const spec: ContainerSpec = { agentId: "hr", image: "orcie-agent:1", storageDir: "/srv/hr", env: {}, cpus: 1, memoryMb: 2048, servicePort: 7000 };
const dirs: string[] = []; const servers: Server[] = []; const running: RunningServer[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "d176-")); dirs.push(d); return d; };
afterEach(async () => {
  for (const s of running.splice(0)) await s.stop();
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The agent's own service on the engine's loopback port: /health and /turn, each only with the agent's token. */
async function agentService(): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return; }
    if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }).end("{\"ok\":true}"); return; }
    if (req.method === "POST" && req.url === "/turn") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.end([{ type: "session", id: "s-1" }, { type: "text", text: "Hello from HR" }].map((x) => JSON.stringify(x) + "\n").join(""));
      });
      return;
    }
    res.writeHead(404).end();
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { port: (s.address() as AddressInfo).port, seen };
}

/** A port on 127.0.0.1 nothing listens on. */
async function closedPort(): Promise<number> {
  const s = createServer(); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port; await new Promise((r) => s.close(r));
  return port;
}

/** Docker says the container is Up and published `port` for it. */
async function upOn(port: number): Promise<ContainerRuntime> {
  const rt = new FakeRuntime(); await rt.ensure(spec);
  return new Proxy(rt, { get: (t, k) => (k === "inspect" ? async () => ({ state: "running", image: spec.image, hostPort: port }) : Reflect.get(t, k, t)) }) as ContainerRuntime;
}

const drain = async (t: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const e of t) out.push(e); return out; };

async function owner(srv: RunningServer, dir: string) {
  const bearer = { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` };
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", ...bearer }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const { csrfToken } = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string };
  return { cookie, csrf: csrfToken };
}

/** The page's own test of a GET /api/resources answer (apps/web/src/api.ts resourceHost): otherwise "The limits could not be read". */
function pageAccepts(r: Record<string, unknown>): boolean {
  const k = ["cpus", "memoryMb", "cpusMin", "cpusMax", "memoryMinMb", "memoryMaxMb"];
  if (k.some((x) => typeof r[x] !== "number" || !Number.isInteger(r[x]) || (r[x] as number) <= 0)) return false;
  return (r["cpusMin"] as number) <= (r["cpusMax"] as number) && (r["memoryMinMb"] as number) <= (r["memoryMaxMb"] as number);
}

describe("#176 audit: a Linux server install whose agent container is Up", () => {
  it("(1) an agent whose container is Up answers turns: the reply comes back, and a refused connection names its cause", async () => {
    const svc = await agentService();
    const credentials = openFileCredentials(tmp(), "default");
    const provider = createClaudeProvider({ runtime: await upOn(svc.port), credentials, agentToken: (id) => (id === "hr" ? TOKEN : undefined), runSignIn: async () => "" });
    const out = await drain(provider.runTurn({ agentId: "hr", sessionRef: undefined, prompt: "hi", model: "sonnet" }));
    expect(out).toContainEqual({ type: "text", text: "Hello from HR" });
    expect(svc.seen).toContain("POST /turn");

    // Up but not taking the connection: not the bare "could not answer", a container_down that names the port (the notice's words).
    const port = await closedPort();
    const refused = createClaudeProvider({ runtime: await upOn(port), credentials, agentToken: () => TOKEN, runSignIn: async () => "" });
    const e = await drain(refused.runTurn({ agentId: "hr", sessionRef: undefined, prompt: "hi", model: "sonnet" })).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: "container_down", reason: { cause: "no_connect", port } });
    const en = JSON.parse(readFileSync(new URL("../../../../apps/web/src/i18n/en.json", import.meta.url), "utf8")) as Record<string, string>;
    expect(en["notice.reason.turn.container_down.no_connect"]).toMatch(/doctor/);
  });

  it("(2) the limits read works on a Linux server install: a failed or empty engine read still answers a size the page accepts", async () => {
    for (const engine of [async () => undefined, async () => ({ cpus: 0, memoryMb: Number.NaN })]) {
      const dir = tmp();
      const base = createAgentContainers({ runtime: new FakeRuntime(), credentials: openFileCredentials(dir, "default"), image: "orcie-agent:1", dataDir: dir });
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers: { ...base, engine } as AgentContainers });
      running.push(srv);
      const { cookie } = await owner(srv, dir);
      const res = await fetch(`${srv.url}/api/resources`, { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(pageAccepts(await res.json() as Record<string, unknown>)).toBe(true);
    }
  });

  it("(3) the doctor reports the failure instead of \"no problems\": an Up agent the server can't reach fails agents-reach, by name and cause", async () => {
    const check = async (port: number) => {
      const dir = tmp();
      const containers = new Proxy({}, { get: (_t, k) => k === "then" ? undefined
        : k === "inspect" ? async () => ({ state: "running", image: spec.image, hostPort: port })
        : k === "token" ? () => TOKEN
        : k === "strayCreated" || k === "hostBlockOrphans" ? async () => []
        : async () => ({ state: "running" }) }) as unknown as AgentContainers;
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers });
      running.push(srv);
      const s = await owner(srv, dir);
      const h = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ name: "Hana", providerId: "fake", profile: { role: "Writer" } }) });
      expect(h.status).toBeLessThan(300);
      const id = (await h.json() as { id: string }).id;
      const body = await (await fetch(`${srv.url}/api/doctor`, { headers: { cookie: s.cookie } })).json() as DoctorBody;
      return { id, rows: body.checks };
    };
    const port = await closedPort();
    const down = await check(port);
    const reach = down.rows.find((c) => c.id === "agents-reach");
    expect(reach).toMatchObject({ level: "fail", action: "restart-agents", agentIds: expect.arrayContaining([down.id]) }); // with the built-in agents, all Up on the same dead port
    expect(reach!.detail).toContain(`Hana shows as running, but the server couldn't connect to it on 127.0.0.1:${port}`);
    expect(down.rows.some((c) => c.level === "fail")).toBe(true); // so not "no problems"

    // The same install with the agent answering: the row is ok, so the fail above is the probe's, not the harness's.
    const svc = await agentService();
    const up = await check(svc.port);
    expect(up.rows.find((c) => c.id === "agents-reach")).toMatchObject({ level: "ok" });
    expect(svc.seen).toContain("GET /health");
  });
});
