// D71: per-agent sudo (lead's order; owner's request #53). The container flags with and without it, the owner's switch with
// the grants warning, and the vault: no secret for an agent with sudo, no new grant to one, audited.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentSecurityFlags, createDockerRuntime, SUDO_LABEL, WORKSPACE_LABEL, type Exec } from "../src/adapters/docker-runtime.js";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import type { ContainerSpec } from "../src/ports.js";
import { ownerSession } from "./browser-auth.js";

const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok" }, cpus: 1, memoryMb: 512, servicePort: 7000, user: "1001:1002" };
const inspectJson = (labels: Record<string, string>) => JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-05T10:00:00Z" }, Image: "sha256:aaa", Config: { Image: "orcie-agent:1", Labels: labels }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } });
function docker(existing?: Record<string, string>) {
  const calls: string[][] = []; let created = false;
  const exec: Exec = async (argv) => {
    calls.push([...argv]);
    const a = argv;
    if (a[0] === "container" && a[1] === "inspect" && String(a.at(-1)).endsWith("-browser")) return { code: 1, stdout: "", stderr: "" };
    if (a[0] === "container" && a[1] === "inspect") return existing || created ? { code: 0, stdout: inspectJson(created ? { [WORKSPACE_LABEL]: "default" } : existing!), stderr: "" } : { code: 1, stdout: "", stderr: "" };
    if (a[0] === "image") return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
    if (a[0] === "run") created = true;
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, calls };
}

describe("D71: the agent container with and without sudo", () => {
  it("without sudo: no capabilities, no-new-privileges, a read-only root; no passwd step", async () => {
    expect(agentSecurityFlags(false)).toEqual(["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only"]);
    const s = docker();
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec);
    const run = s.calls.find((c) => c[0] === "run")!;
    expect(run).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "no-new-privileges", "--read-only", `${SUDO_LABEL}=0`]));
    expect(run).not.toContain("--cap-add");
    expect(s.calls.some((c) => c[0] === "exec")).toBe(false);
  });
  it("with sudo: only the six capabilities, no no-new-privileges, a writable root; never NET_ADMIN, NET_RAW, --privileged or the Docker socket; the same limits", async () => {
    const s = docker();
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec, sudo: true });
    const run = s.calls.find((c) => c[0] === "run")!;
    const added = run.flatMap((x, i) => (x === "--cap-add" ? [run[i + 1]] : []));
    expect(added.sort()).toEqual(["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETGID", "SETUID"]);
    expect(run).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "--pids-limit", "--memory-swap", "512m", "--tmpfs", `${SUDO_LABEL}=1`, "--user", "1001:1002"]));
    const all = run.join(" ");
    expect(all).not.toMatch(/no-new-privileges|--read-only|--privileged|NET_ADMIN|NET_RAW|docker\.sock|seccomp=unconfined|--network host|--pid host/);
    // sudo needs the container's uid in /etc/passwd: added as root, right after the start.
    const ex = s.calls.find((c) => c[0] === "exec")!;
    expect(ex.slice(0, 3)).toEqual(["exec", "-u", "0"]);
    expect(ex.at(-1)).toContain("agent:x:1001:1002:");
    // and in /etc/shadow, or pam_unix refuses the account before sudoers is read (commander, acceptance, cee94d0)
    expect(ex.at(-1)).toContain(":*:20000:0:99999:7:::");
  });
  it("switching sudo recreates the container (its label differs)", async () => {
    const s = docker({ [WORKSPACE_LABEL]: "default", [SUDO_LABEL]: "0" });
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec, sudo: true });
    expect(s.calls.some((c) => c[0] === "rm")).toBe(true);
  });
});

describe("D71: the owner's switch and the vault", () => {
  let srv: RunningServer | undefined; let dir = ""; let keyDir = "";
  afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });
  async function stack() {
    dir = mkdtempSync(join(tmpdir(), "orcie-d71-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d71-key-"));
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: r.status === 204 ? undefined : await r.json() as any };
    };
    const agent = async (name: string) => (await call("POST", "/api/agents", { name, providerId: "fake" })).body as { id: string; dmId: string };
    const entry = async (service: string) => (await call("POST", "/api/vault", { service, account: "me@example.com", secret: "Canary-D71-long-secret", url: "https://login.example/" })).body as { id: string };
    const vaultGet = async (a: { dmId: string }, service: string) => {
      fake.script([{ tools: [{ name: "vault_get", args: { service } }] }]);
      expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "sign in", clientMessageId: `m-${Math.random().toString(36).slice(2)}` })).status).toBe(201);
      await srv!.idle();
      return fake.turns.at(-1)!.toolResults[0]!;
    };
    const audit = async (prefix: string) => ((await call("GET", `/api/audit?kind=${prefix}`)).body.entries as Array<{ kind: string; detail: string; agentId?: string }>);
    return { call, agent, entry, vaultGet, audit };
  }

  it("off for a new agent; on and off by the owner, audited; a closed body", async () => {
    const s = await stack();
    const a = await s.agent("Builder");
    const list = (await s.call("GET", "/api/agents")).body.agents as Array<{ id: string; sudo?: boolean }>;
    expect(list.find((x) => x.id === a.id)?.sudo).toBeUndefined();
    for (const bad of [{}, { on: "yes" }, { on: true, extra: 1 }, { on: true, confirm: "y" }]) expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, bad)).status).toBe(400);
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true })).body.sudo).toBe(true);
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: false })).body.sudo).toBeUndefined();
    expect((await s.audit("agent.sudo")).map((e) => e.detail).reverse()).toEqual(["false -> true", "true -> false"]);
    expect((await s.call("PUT", "/api/agents/nobody/sudo", { on: true })).status).toBe(404);
  });

  it("commander's test: an agent with sudo gets no secret, and no new grant", async () => {
    const s = await stack();
    const a = await s.agent("Rooty");
    const e = await s.entry("Bank");
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true })).status).toBe(200);
    const g = await s.call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [a.id] });
    expect(g.status).toBe(400);
    expect(g.body.code).toBe("grant_sudo");
    expect(g.body.error).toMatch(/^Not available to agents with sudo/);
    const r = await s.vaultGet(a, "Bank");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Canary-D71");
  });

  it("sudo turned on for an agent with a grant: warned with the grants, then the next vault_get is refused (vault_sudo, audited)", async () => {
    const s = await stack();
    const a = await s.agent("Granted");
    const e = await s.entry("Bank");
    expect((await s.call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [a.id] })).status).toBe(200);
    expect((await s.vaultGet(a, "Bank")).ok).toBe(true); // works before
    const w = await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true });
    expect(w.status).toBe(409);
    expect(w.body).toMatchObject({ code: "sudo_has_grants", grants: ["Bank"] });
    expect((await s.call("GET", "/api/agents")).body.agents.find((x: { id: string }) => x.id === a.id).sudo).toBeUndefined(); // not switched yet
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true, confirm: true })).body.sudo).toBe(true);
    const r = await s.vaultGet(a, "Bank");
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/^vault_sudo/);
    expect(JSON.stringify(r)).not.toContain("Canary-D71");
    expect((await s.audit("vault.refused")).some((x) => x.agentId === a.id && x.detail === "vault_get: vault_sudo")).toBe(true);
    // The existing grant stays (it can be taken away), and works again once sudo is off.
    expect((await s.call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [a.id] })).status).toBe(200);
    await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: false });
    expect((await s.vaultGet(a, "Bank")).ok).toBe(true);
  });
});
