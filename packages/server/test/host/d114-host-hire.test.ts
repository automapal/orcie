// D114 Hire "Run on this Mac" (Author: automapal-backend-dev): the first owner's own hire only, while the switch is on, into a
// folder inside home that isn't home or the data folder; ~/ is expanded. HR's hire tool can't send `host`.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { parseCreateAgent } from "../../src/domain/agents.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let srv: RunningServer | undefined; let dir: string | undefined; let home: string | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, home]) if (d) rmSync(d, { recursive: true, force: true }); });

async function boot(serverMode = false, hostOs?: NodeJS.Platform) {
  dir = mkdtempSync(join(tmpdir(), "d114h-")); home = mkdtempSync(join(tmpdir(), "d114home-"));
  mkdirSync(join(home, "projects", "site"), { recursive: true });
  const providers = createProviderRegistry();
  providers.register(new FakeProvider("claude"));
  openFileCredentials(dir, "default").put("provider", "claude", "test-login-not-a-secret");
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", hostHome: home, ...(serverMode ? { serverMode: true } : {}), ...(hostOs ? { hostOs } : {}) });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const code = async (r: Response) => [r.status, ((await r.json().catch(() => ({}))) as { code?: string }).code];
  return { call, code, home: home!, dir: dir! };
}

describe("D114 Hire: Run on this Mac", () => {
  it("is refused while the switch is off; once on, ~/ is expanded and the agent shows its folder and session", async () => {
    const { call, code, home } = await boot();
    const hire = { name: "Mac", providerId: "claude", host: { folder: "~/projects/site" } };
    expect(await code(await call("POST", "/api/agents", hire))).toEqual([409, "host_agents_off"]);
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const r = await call("POST", "/api/agents", hire);
    expect(r.status).toBe(201);
    const a = await r.json() as { id: string; providerId: string; host?: { folder: string; state: string; off?: true }; web: boolean; browser: boolean };
    expect(a.providerId).toBe("host");
    expect((a as { kind?: string }).kind).toBe("host"); // slice 2's first commit (lead): not "container"
    expect(a.host?.folder.endsWith(join("projects", "site"))).toBe(true);
    expect(a.host?.folder.startsWith("/")).toBe(true);
    expect(a.host?.state).toBe("stopped");
    expect(a.host?.off).toBeUndefined();
    expect([a.web, a.browser]).toEqual([false, false]);
    expect(((await (await call("GET", `/api/audit?kind=agent.hired_host`)).json()) as { entries: unknown[] }).entries).toHaveLength(1);
    // off: still listed, greyed out
    expect((await call("PUT", "/api/safety/host-agents", { on: false })).status).toBe(200);
    const list = await (await call("GET", "/api/agents")).json() as { agents: Array<{ id: string; host?: { off?: true } }> };
    expect(list.agents.find((x) => x.id === a.id)?.host?.off).toBe(true);
    void home;
  });
  it("D117: on a server install host agents are unavailable: the switch can't go on, a hire is refused, and the state says so", async () => {
    const { call, code } = await boot(true);
    expect(await code(await call("PUT", "/api/safety/host-agents", { on: true }))).toEqual([409, "host_agents_unavailable"]);
    expect(await code(await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/projects/site" } }))).toEqual([409, "host_agents_unavailable"]);
    expect(await (await call("GET", "/api/safety/host-agents")).json()).toEqual({ on: false, unavailable: true });
    expect((await call("PUT", "/api/safety/host-agents", { on: false })).status).toBe(200); // turning it off is still harmless
  });
  it("Windows audit m2: on Windows host agents are unavailable, and the state names the OS", async () => {
    const { call, code } = await boot(false, "win32");
    const put = await call("PUT", "/api/safety/host-agents", { on: true });
    expect(((await put.clone().json()) as { error: string }).error).toMatch(/macOS or Linux/);
    expect(await code(put)).toEqual([409, "host_agents_unavailable"]);
    expect(await code(await call("POST", "/api/agents", { name: "PC", providerId: "claude", host: { folder: "~/projects/site" } }))).toEqual([409, "host_agents_unavailable"]);
    expect(await (await call("GET", "/api/safety/host-agents")).json()).toEqual({ on: false, unavailable: true, platform: "win32" });
  });
  it("a host agent is never granted to a member (D116): the grant is refused with bad_grants", async () => {
    const { call, code } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/projects/site" } })).json() as { id: string };
    const link = await call("POST", "/api/invite-links", { role: "member", canSend: true, agents: [a.id] });
    expect(await code(link)).toEqual([400, "bad_grants"]);
  });
  it("a host agent has no container: sudo, resources and a provider switch are refused with no_container (QA on 9f1176ed)", async () => {
    const { call, code } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/projects/site" } })).json() as { id: string };
    expect(await code(await call("PUT", `/api/agents/${a.id}/sudo`, { on: true }))).toEqual([409, "no_container"]);
    expect(await code(await call("PATCH", `/api/agents/${a.id}`, { web: true }))).toEqual([400, "host_no_container_options"]);
    expect(await code(await call("PATCH", `/api/agents/${a.id}`, { browser: true }))).toEqual([400, "host_no_container_options"]);
    expect((await call("PATCH", `/api/agents/${a.id}`, { web: false, profile: { role: "Web developer" } })).status).toBe(200);
    expect(await code(await call("PUT", `/api/agents/${a.id}/resources`, { cpus: 2 }))).toEqual([409, "no_container"]);
    expect(await code(await call("PUT", `/api/agents/${a.id}/resources`, { providerId: "fake", model: "fake" }))).toEqual([409, "no_container"]);
    const after = await (await call("GET", "/api/agents")).json() as { agents: Array<{ id: string; providerId: string }> };
    expect(after.agents.find((x) => x.id === a.id)).toMatchObject({ providerId: "host" });
  });
  it("refuses each bad folder with its code, another provider, and container options", async () => {
    const { call, code, home, dir } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    mkdirSync(join(dir, "inside"), { recursive: true });
    symlinkSync(tmpdir(), join(home, "out-link"));
    const h = (folder: string, extra: Record<string, unknown> = {}) => call("POST", "/api/agents", { name: "M", providerId: "claude", host: { folder }, ...extra });
    expect(await code(await h("projects/site"))).toEqual([400, "folder_not_absolute"]);
    expect(await code(await h("~/nope"))).toEqual([400, "folder_missing"]);
    expect(await code(await h(tmpdir()))).toEqual([400, "folder_outside_home"]);
    expect(await code(await h("~/out-link"))).toEqual([400, "folder_outside_home"]); // judged by where the link points
    expect(await code(await h("~"))).toEqual([400, "folder_is_home"]);
    expect(await code(await h(join(dir, "inside")))).toEqual([400, "folder_outside_home"]); // the data folder is outside this test's home
    expect(await code(await call("POST", "/api/agents", { name: "M", providerId: "fake", host: { folder: "~/projects/site" } }))).toEqual([400, "host_claude_only"]);
    expect(await code(await h("~/projects/site", { web: true }))).toEqual([400, "host_no_container_options"]);
  });
  it("QA on 6077e4a2: a folder where files run as the owner later is refused (dot-folders, ~/Library, ~/Applications, by real path)", async () => {
    const { call, code, home } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    for (const d of [".ssh", ".config/x", "Library/LaunchAgents", "Applications/x", "proj/.git", "proj/sub/.hidden", "LIBRARY/y"]) mkdirSync(join(home, d), { recursive: true });
    symlinkSync(join(home, ".ssh"), join(home, "projects", "keys-link"));
    const h = (folder: string) => call("POST", "/api/agents", { name: "M", providerId: "claude", host: { folder } });
    for (const f of ["~/.ssh", "~/.config/x", "~/Library/LaunchAgents", "~/Applications/x", "~/proj/.git", "~/proj/sub/.hidden", "~/projects/keys-link"]) {
      expect(await code(await h(f)), f).toEqual([400, "folder_unsafe"]);
    }
    expect((await h("~/proj")).status).toBe(201); // a dot-folder below it is fine; only the agent's own folder is judged
  });
  it("HR's hire tool never makes a host agent: `host` is an unknown field without allowHost", () => {
    const host = { cpus: 8, memoryMb: 16384 } as never;
    expect(parseCreateAgent({ name: "M", providerId: "claude", host: { folder: "/x" } }, ["claude"], host).ok).toBe(false);
    expect(parseCreateAgent({ name: "M", providerId: "claude", host: { folder: "/x" } }, ["claude"], host, { allowHost: true }).ok).toBe(true);
  });
});
