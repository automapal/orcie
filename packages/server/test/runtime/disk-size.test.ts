// The disk limit's per-agent size (Profile's disk field): PUT /api/agents/:id/resources {diskGb}, and the sizes on the view.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { DiskTooSmall } from "../../src/adapters/agent-disks.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { checkResourceChange } from "../../src/domain/resources.js";

const HOST = { cpus: 8, memoryMb: 16384 };

/** A runtime with disks: records resizes and the order of container calls; `df` reports `usedKb`. */
class DiskRuntime extends FakeRuntime {
  log: string[] = [];
  usedKb = 2 * 1024 * 1024;
  failResize: Error | undefined;
  hold: Promise<void> | undefined;
  override async remove(agentId: string) { this.log.push(`remove ${agentId}`); await super.remove(agentId); }
  override async ensure(spec: Parameters<FakeRuntime["ensure"]>[0]) { this.log.push(`ensure ${spec.agentId} ${spec.disk?.gb ?? "-"}`); return super.ensure(spec); }
  override async exec() { return { code: 0, stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/loop7 20000000 ${this.usedKb} 1 1% /data\n`, stderr: "" }; }
  async resizeDisk(agentId: string, _dir: string, gb: number) {
    this.log.push(`resize ${agentId} ${gb}`);
    if (this.hold) await this.hold;
    if (this.failResize) throw this.failResize;
  }
}

describe("diskGb in a resources change (pure)", () => {
  it("takes 10, 20 or 40 on its own, and refuses other sizes or company", () => {
    expect(checkResourceChange({ diskGb: 40 }, HOST, ["sonnet"])).toEqual({ ok: true, value: { diskGb: 40 } });
    for (const bad of [{ diskGb: 15 }, { diskGb: "20" }, { diskGb: 0 }, { diskGb: 20.5 }, { diskGb: 20, cpus: 2 }, { diskGb: 20, model: "sonnet" }]) {
      expect(checkResourceChange(bad, HOST, ["sonnet"]).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("the disk size through the server", () => {
  let dir: string; let srv: RunningServer; let runtime: DiskRuntime; let containers: ReturnType<typeof createAgentContainers>;
  /** While set, the agent service's answer waits: a turn stays running. */
  let turnGate: Promise<void> | undefined;
  const j = (r: Response) => r.json() as Promise<any>;
  async function start(disks: boolean) {
    dir = mkdtempSync(join(tmpdir(), "orcie-disksize-"));
    const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
    runtime = new DiskRuntime();
    containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir, ...(disks ? { disks: { dataGb: 20, browserGb: 2 } } : {}) });
    const providers = createProviderRegistry();
    providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: (async () => { if (turnGate) await turnGate; return new Response(""); }) as unknown as typeof fetch }));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hostResources: HOST });
  }
  afterEach(async () => { turnGate = undefined; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
  async function login() {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
    return { cookie, csrf: me.csrfToken as string };
  }
  type S = { cookie: string; csrf: string };
  const post = (path: string, body: unknown, s: S) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
  const put = (id: string, body: unknown, s: S) => fetch(`${srv.url}/api/agents/${id}/resources`, { method: "PUT", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
  const agent = async (s: S, id: string) => ((await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie: s.cookie } }))).agents as any[]).find((a) => a.id === id);
  const audit = async (s: S) => ((await j(await fetch(`${srv.url}/api/audit?kind=agent.resources`, { headers: { cookie: s.cookie } }))).entries as any[]).map((e) => e.detail);
  async function hire(s: S) { await post("/api/agents", { name: "Dee", providerId: "claude" }, s); await srv.idle(); runtime.log = []; }

  describe("with the disk limit on", () => {
    beforeEach(() => start(true));

    it("shows the size, and what is in use once it has been read", async () => {
      const s = await login(); await hire(s);
      expect((await agent(s, "dee")).resources).toMatchObject({ cpus: 1, memoryMb: 2048, diskGb: 20 });
      await new Promise((r) => setTimeout(r, 50)); // the reading is made in the background
      expect((await agent(s, "dee")).resources).toMatchObject({ diskGb: 20, diskUsedGb: 2 });
      expect((await agent(s, "dee")).resources.browserDiskGb).toBeUndefined(); // browser off
    });

    it("grows live: no restart, stored, audited, and later starts use the new size", async () => {
      const s = await login(); await hire(s);
      const r = await put("dee", { diskGb: 40 }, s);
      expect(r.status).toBe(200);
      expect((await j(r)).agent.resources.diskGb).toBe(40);
      expect(runtime.log).toEqual(["resize dee 40"]);
      expect(await audit(s)).toContain("disk 20 -> 40 GB");
      await runtime.remove("dee"); runtime.log = [];
      await post("/api/conversations/dm-dee/messages", { text: "hi", clientMessageId: "g1" }, s); await srv.idle();
      expect(runtime.log).toContain("ensure dee 40");
    });

    it("shrinks offline: the container goes, the disk shrinks, the container comes back at the new size", async () => {
      const s = await login(); await hire(s);
      const r = await put("dee", { diskGb: 10 }, s);
      expect(r.status).toBe(200);
      expect(runtime.log).toEqual(["remove dee", "resize dee 10", "ensure dee 10"]);
      expect((await agent(s, "dee")).resources.diskGb).toBe(10);
      expect(await audit(s)).toContain("disk 20 -> 10 GB");
    });

    it("refuses a shrink the files don't fit (with 1 GB to spare) before anything stops: 400 disk_too_small", async () => {
      const s = await login(); await hire(s);
      runtime.usedKb = Math.round(9.5 * 1024 * 1024);
      const r = await put("dee", { diskGb: 10 }, s);
      expect(r.status).toBe(400);
      expect(await j(r)).toMatchObject({ code: "disk_too_small", usedGb: 9.5 });
      expect(runtime.log).toEqual([]);
      expect((await agent(s, "dee")).resources.diskGb).toBe(20);
      expect(await audit(s)).toEqual([]);
    });

    it("when resize2fs says the files don't fit, 400 disk_too_small, the old size kept and the container started again", async () => {
      const s = await login(); await hire(s);
      runtime.failResize = new DiskTooSmall("no");
      const r = await put("dee", { diskGb: 10 }, s);
      expect(r.status).toBe(400);
      expect((await j(r)).code).toBe("disk_too_small");
      expect(runtime.log).toEqual(["remove dee", "resize dee 10", "ensure dee 20"]);
      expect((await agent(s, "dee")).resources.diskGb).toBe(20);
    });

    it("any other failure: 503 disk_resize_failed, the size unchanged, nothing audited", async () => {
      const s = await login(); await hire(s);
      runtime.failResize = new Error("resize2fs: boom");
      const r = await put("dee", { diskGb: 40 }, s);
      expect(r.status).toBe(503);
      expect((await j(r)).code).toBe("disk_resize_failed");
      expect((await agent(s, "dee")).resources.diskGb).toBe(20);
      expect(await audit(s)).toEqual([]);
    });

    it("refuses diskGb with other fields, and other sizes, changing nothing", async () => {
      const s = await login(); await hire(s);
      for (const body of [{ diskGb: 40, cpus: 2 }, { diskGb: 15 }]) {
        const r = await put("dee", body, s);
        expect(r.status).toBe(400);
        expect((await j(r)).code).toBe("bad_resources");
      }
      expect(runtime.log).toEqual([]);
      expect((await agent(s, "dee")).resources).toMatchObject({ cpus: 1, diskGb: 20 });
    });

    it("one change at a time per agent: a second one while a shrink runs gets 409 disk_resize_running (QA)", async () => {
      const s = await login(); await hire(s);
      let release!: () => void; runtime.hold = new Promise((r) => { release = r; });
      const first = put("dee", { diskGb: 10 }, s);
      await new Promise((r) => setTimeout(r, 30));
      for (const body of [{ diskGb: 10 }, { diskGb: 40 }]) {
        const r = await put("dee", body, s);
        expect(r.status).toBe(409);
        expect((await j(r)).code).toBe("disk_resize_running");
      }
      release();
      expect((await first).status).toBe(200);
      expect(runtime.log.filter((l) => l.startsWith("resize"))).toEqual(["resize dee 10"]);
      expect((await agent(s, "dee")).resources.diskGb).toBe(10);
    });

    it("the lock is taken before the container is looked at: a start asked for at once still waits (QA)", async () => {
      const s = await login(); await hire(s);
      let release!: () => void; runtime.hold = new Promise((r) => { release = r; });
      const inspect = runtime.inspect.bind(runtime); let started: Promise<unknown> | undefined;
      // A turn's start arrives while the shrink is still asking whether the container exists.
      // (The first inspect is the used-space reading, before the idle check; the second is the shrink's own.)
      let calls = 0;
      runtime.inspect = async (id: string) => { if (++calls === 2) started ??= containers.ensure("dee"); return inspect(id); };
      const shrink = put("dee", { diskGb: 10 }, s);
      for (let i = 0; i < 400 && runtime.log.length < 2; i++) await new Promise((r) => setTimeout(r, 25)); // wait for the log, not a fixed pause: a loaded box is slow
      await new Promise((r) => setTimeout(r, 30)); // then give a start that slipped in a moment to show
      expect(runtime.log).toEqual(["remove dee", "resize dee 10"]); // the start did not slip in before the remove
      release();
      expect((await shrink).status).toBe(200);
      await started;
      expect(runtime.log.slice(2).every((l) => l === "ensure dee 10")).toBe(true);
    });

    it("a start asked for during a shrink waits until the disk is back", async () => {
      const s = await login(); await hire(s);
      let release!: () => void; runtime.hold = new Promise((r) => { release = r; });
      const shrink = put("dee", { diskGb: 10 }, s);
      for (let i = 0; i < 400 && runtime.log.length < 2; i++) await new Promise((r) => setTimeout(r, 25));
      await post("/api/conversations/dm-dee/messages", { text: "hi", clientMessageId: "w1" }, s);
      for (let i = 0; i < 400 && runtime.log.length < 2; i++) await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) => setTimeout(r, 30));
      expect(runtime.log).toEqual(["remove dee", "resize dee 10"]); // the turn's start is waiting
      release();
      expect((await shrink).status).toBe(200);
      await srv.idle();
      expect(runtime.log.slice(2).every((l) => l === "ensure dee 10")).toBe(true);
    });
    it("refuses a shrink while a turn runs: 409 disk_shrink_needs_stop, nothing stopped or changed; the same shrink works once idle", async () => {
      const s = await login(); await hire(s);
      let release!: () => void; turnGate = new Promise((r) => { release = r; });
      await post("/api/conversations/dm-dee/messages", { text: "hi", clientMessageId: "t1" }, s);
      await expect.poll(async () => (await agent(s, "dee")).status).toBe("working");
      runtime.log = [];
      const r = await put("dee", { diskGb: 10 }, s);
      expect(r.status).toBe(409);
      expect(await j(r)).toMatchObject({ code: "disk_shrink_needs_stop", error: "Dee is working; try again when it's idle" });
      expect(runtime.log, "the running turn's container is left alone").toEqual([]);
      expect((await agent(s, "dee")).resources.diskGb).toBe(20);
      expect(await audit(s)).toEqual([]);
      // A grow doesn't need the agent idle.
      expect((await put("dee", { diskGb: 40 }, s)).status).toBe(200);
      release(); turnGate = undefined; await srv.idle();
      expect((await put("dee", { diskGb: 20 }, s)).status).toBe(200);
      expect(await audit(s)).toEqual(expect.arrayContaining(["disk 20 -> 40 GB", "disk 40 -> 20 GB"]));
    });
  });

  describe("with the disk limit off", () => {
    beforeEach(() => start(false));
    it("shows no disk fields and answers diskGb with 409 no_disk", async () => {
      const s = await login(); await hire(s);
      expect((await agent(s, "dee")).resources).toEqual({ cpus: 1, memoryMb: 2048 });
      const r = await put("dee", { diskGb: 40 }, s);
      expect(r.status).toBe(409);
      expect((await j(r)).code).toBe("no_disk");
    });
  });
});
