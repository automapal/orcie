// D71: per-agent sudo (lead's order; owner's request #53). The container flags with and without it, the owner's switch with
// the grants warning, and the vault: no secret for an agent with sudo, no new grant to one, audited.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentSecurityFlags, createDockerRuntime, SUDO_GITCONFIG, SKILLS_LABEL, SKILLS_MOUNT, SUDO_LABEL, SUDO_RO_DIRS, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import type { ContainerSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "tok" }, cpus: 1, memoryMb: 512, servicePort: 7000, user: "1001:1002" };
const inspectJson = (labels: Record<string, string>) => JSON.stringify({ Id: "cid-1", State: { Running: true, StartedAt: "2026-12-05T10:00:00Z" }, Image: "sha256:aaa", Config: { Image: "orcie-agent:1", Labels: labels }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } });
function docker(existing?: Record<string, string>) {
  const calls: string[][] = []; let created = false;
  const exec: Exec = async (argv) => {
    calls.push([...argv]);
    const a = argv;
    if (a[0] === "container" && a[1] === "inspect" && String(a.at(-1)).endsWith("-browser")) return { code: 1, stdout: "", stderr: "" };
    if (a[0] === "container" && a[1] === "inspect") return existing || created ? { code: 0, stdout: inspectJson(created ? { [WORKSPACE_LABEL]: "default" } : existing!), stderr: "" } : { code: 1, stdout: "", stderr: "" };
    if (a[0] === "volume" && a[1] === "inspect") return { code: 1, stdout: "", stderr: "" };
    if (a[0] === "image") return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
    // D152: the helper that fills the read-only volumes lists the image's directories (here: all of them).
    if (a[0] === "run" && a.includes("--rm")) return { code: 0, stdout: "0\n1\n2\n3\n4\n5\n6\n7\n", stderr: "" };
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
    const run = s.calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
    expect(run).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "no-new-privileges", "--read-only", `${SUDO_LABEL}=0`]));
    expect(run).not.toContain("--cap-add");
    expect(s.calls.some((c) => c[0] === "exec")).toBe(false);
  });
  it("with sudo: only the six capabilities, no no-new-privileges, a writable root; never NET_ADMIN, NET_RAW, --privileged or the Docker socket; the same limits", async () => {
    const s = docker();
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec, sudo: true });
    const run = s.calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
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
  it("D152: a sudo container mounts Orcie's own files read-only, git reads its system config from there, and the preload is cleared", async () => {
    const s = docker();
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec, sudo: true });
    const run = s.calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
    const ro = run.filter((x) => x.startsWith("type=volume,src=orcie-ro-") && x.endsWith(",readonly"));
    expect(ro.map((x) => /dst=([^,]+)/.exec(x)![1]).sort()).toEqual([...SUDO_RO_DIRS].sort());
    for (const d of ["/app", "/etc/claude-code", "/opt/claude-code", "/opt/dsh", "/usr/local/bin"]) expect(SUDO_RO_DIRS).toContain(d);
    expect(run).toContain(`GIT_CONFIG_SYSTEM=${SUDO_GITCONFIG}`);
    expect(run.join(" ")).not.toMatch(/SYS_ADMIN/);
    // the volumes are filled once by a root helper without network
    const fill = s.calls.find((c) => c[0] === "run" && c.includes("--rm"))!;
    expect(fill).toEqual(expect.arrayContaining(["--network", "none", "--user", "0"]));
    // #176: the fill helper is a named, labelled one-shot [automapal-orcie-be-4]
    expect(fill.slice(0, 6)).toEqual(["run", "--rm", "--name", expect.stringMatching(/^orcie-probe-[a-f0-9]{12}$/), "--label", "orcie.probe=1"]);
    expect(s.calls.find((c) => c[0] === "exec")!.at(-1)).toContain("rm -f /etc/ld.so.preload");
  });
  it("#176: a fill helper whose start fails is removed by name, and ensure fails with the cause [automapal-orcie-be-4]", async () => {
    const s = docker();
    const inner = s.exec;
    const exec: Exec = async (argv, input, t) => (argv[0] === "run" && argv.includes("--rm") ? (s.calls.push([...argv]), { code: 125, stdout: "", stderr: "Error response from daemon: no space left on device" }) : inner(argv, input, t));
    await expect(createDockerRuntime({ workspaceId: "default", exec }).ensure({ ...spec, sudo: true })).rejects.toThrow(/container runtime failed: run \(Error response from daemon: no space left/);
    const fill = s.calls.find((c) => c[0] === "run" && c.includes("--rm"))!;
    expect(s.calls).toContainEqual(["rm", "-f", fill[3]]);
  });
  it("D152: without sudo no read-only volume and no helper run", async () => {
    const s = docker();
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec);
    expect(s.calls.some((c) => c.includes("--rm"))).toBe(false);
    expect(s.calls.flat().some((x) => x.includes("orcie-ro-") || x.startsWith("GIT_CONFIG_SYSTEM"))).toBe(false);
  });
  it("switching sudo recreates the container (its label differs)", async () => {
    const s = docker({ [WORKSPACE_LABEL]: "default", [SUDO_LABEL]: "0" });
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec, sudo: true });
    expect(s.calls.some((c) => c[0] === "rm")).toBe(true);
  });
});

describe("#642: the skills snapshot in the agent container", () => {
  const hash = "a".repeat(64), skills = { dir: `/srv/skills/alice/${hash}`, hash };
  const runOf = (s: ReturnType<typeof docker>) => s.calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
  it("is bind-mounted read-only at /opt/orcie-skills with its hash as a label, in a sudo container too", async () => {
    for (const sudo of [false, true]) {
      const s = docker();
      await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure({ ...spec, sudo, skills });
      const run = runOf(s);
      expect(run).toEqual(expect.arrayContaining([`${SKILLS_LABEL}=${hash}`, "--mount", `type=bind,src=${skills.dir},dst=${SKILLS_MOUNT},readonly`]));
      // Root in a sudo container has no SYS_ADMIN, so it can't remount the snapshot writable.
      expect(run.join(" ")).not.toMatch(/SYS_ADMIN|--privileged/);
    }
  });
  it("without skills nothing is mounted and the label is none", async () => {
    const s = docker();
    await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec);
    const run = runOf(s);
    expect(run).toContain(`${SKILLS_LABEL}=none`);
    expect(run.join(" ")).not.toContain(SKILLS_MOUNT);
  });
  it("a new snapshot recreates the container; the same one, or none on a container from before, keeps it", async () => {
    const changed = docker({ [WORKSPACE_LABEL]: "default", [SKILLS_LABEL]: "b".repeat(64) });
    await createDockerRuntime({ workspaceId: "default", exec: changed.exec }).ensure({ ...spec, skills });
    expect(changed.calls.some((c) => c[0] === "rm")).toBe(true);
    const removed = docker({ [WORKSPACE_LABEL]: "default", [SKILLS_LABEL]: hash });
    await createDockerRuntime({ workspaceId: "default", exec: removed.exec }).ensure(spec);
    expect(removed.calls.some((c) => c[0] === "rm")).toBe(true);
    // A Docker that keeps the labels of the last run: a second ensure with the same snapshot reuses the container.
    let labels: Record<string, string> | undefined; const calls: string[][] = [];
    const keep: Exec = async (a) => {
      calls.push([...a]);
      if (a[0] === "container" && a[1] === "inspect" && String(a.at(-1)).endsWith("-browser")) return { code: 1, stdout: "", stderr: "" };
      if (a[0] === "container" && a[1] === "inspect") return labels ? { code: 0, stdout: inspectJson(labels), stderr: "" } : { code: 1, stdout: "", stderr: "" };
      if (a[0] === "volume" && a[1] === "inspect") return { code: 1, stdout: "", stderr: "" };
      if (a[0] === "image") return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
      if (a[0] === "run" && a.includes("--detach")) labels = Object.fromEntries(a.flatMap((x, i) => (a[i - 1] === "--label" ? [x.split("=", 2) as [string, string]] : [])));
      return { code: 0, stdout: "", stderr: "" };
    };
    const rt = createDockerRuntime({ workspaceId: "default", exec: keep });
    await rt.ensure({ ...spec, skills }); await rt.ensure({ ...spec, skills });
    expect(calls.filter((c) => c[0] === "run" && c.includes("--detach"))).toHaveLength(1);
    // A container from before #642 has no label at all, which counts as "none": an agent without skills is not recreated.
    delete labels![SKILLS_LABEL];
    await rt.ensure(spec);
    expect(calls.some((c) => c[0] === "rm")).toBe(false);
    await rt.ensure({ ...spec, skills });
    expect(calls.some((c) => c[0] === "rm")).toBe(true);
  });
  it("refuses a bad hash or a path that would break the mount", async () => {
    const rt = createDockerRuntime({ workspaceId: "default", exec: docker().exec });
    for (const bad of [{ dir: skills.dir, hash: "x" }, { dir: "/srv/a,dst=/etc", hash }, { dir: "/srv/../etc", hash }, { dir: "rel", hash }]) {
      await expect(rt.ensure({ ...spec, skills: bad })).rejects.toThrow("invalid skills snapshot");
    }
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

  it("D152: on for a new agent; off and on by the owner, audited; a closed body", async () => {
    const s = await stack();
    const a = await s.agent("Builder");
    const sudoOf = async () => ((await s.call("GET", "/api/agents")).body.agents as Array<{ id: string; sudo?: boolean }>).find((x) => x.id === a.id)?.sudo;
    expect(await sudoOf()).toBe(true);
    for (const bad of [{}, { on: "yes" }, { on: true, extra: 1 }, { on: true, confirm: "y" }]) expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, bad)).status).toBe(400);
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: false })).body.sudo).toBeUndefined();
    expect(await sudoOf()).toBeUndefined();
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true })).body.sudo).toBe(true);
    expect((await s.audit("agent.sudo")).map((e) => e.detail).reverse()).toEqual(["true -> false", "false -> true"]);
    expect((await s.call("PUT", "/api/agents/nobody/sudo", { on: true })).status).toBe(404);
  });

  it("D152: an agent with sudo gets its granted secret, audited (sudo); the grant route accepts it", async () => {
    const s = await stack();
    const a = await s.agent("Rooty");
    const e = await s.entry("Bank");
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true })).status).toBe(200);
    expect((await s.call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [a.id] })).status).toBe(200);
    expect((await s.vaultGet(a, "Bank")).ok).toBe(true);
    expect((await s.audit("vault.get")).some((x) => x.agentId === a.id && /\(sudo\)$/.test(x.detail))).toBe(true);
  });

  it("D152: turning sudo on for an agent holding a grant needs no confirm (no 409), and the grant keeps working", async () => {
    const s = await stack();
    const a = await s.agent("Granted");
    const e = await s.entry("Bank");
    await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: false });
    expect((await s.call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [a.id] })).status).toBe(200);
    expect((await s.vaultGet(a, "Bank")).ok).toBe(true);
    expect((await s.call("PUT", `/api/agents/${a.id}/sudo`, { on: true })).status).toBe(200);
    expect((await s.vaultGet(a, "Bank")).ok).toBe(true);
  });

  it("D152 migration: existing agents get sudo once, HR and an owner's explicit off are skipped", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d152-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d152-key-"));
    const providers = createProviderRegistry(); providers.register(new FakeProvider("fake"));
    const opts = { port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") };
    srv = await startServer(opts);
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const post = async (path: string, body: unknown, method = "POST") => (await fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify(body) })).json() as Promise<any>;
    const old = await post("/api/agents", { name: "Old", providerId: "fake" });
    const off = await post("/api/agents", { name: "Off", providerId: "fake" });
    await post(`/api/agents/${off.id}/sudo`, { on: false }, "PUT");
    await srv.stop(); srv = undefined;
    // Back to the pre-D152 schema: sudo off for Old, no migration marker.
    const { DatabaseSync } = await import("node:sqlite");
    const dbFile = join(dir, "orcie.db");
    const db = new DatabaseSync(dbFile);
    db.exec(`UPDATE agents SET sudo_on = 0 WHERE id = '${old.id}'`);
    db.exec("ALTER TABLE agents DROP COLUMN sudo_default");
    db.close();
    srv = await startServer(opts);
    const s2 = await ownerSession(srv.url, dir, false);
    const list = (await (await fetch(`${srv.url}/api/agents`, { headers: { cookie: s2.cookie } })).json() as any).agents as Array<{ id: string; role?: string; sudo?: boolean }>;
    expect(list.find((x) => x.id === old.id)?.sudo).toBe(true);
    expect(list.find((x) => x.id === off.id)?.sudo).toBeUndefined();
    expect(list.filter((x) => x.role === "hr").every((x) => x.sudo === undefined)).toBe(true);
  });
});
