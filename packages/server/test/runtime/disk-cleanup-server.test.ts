// QA #1470 [automapal-orcie-be-2]: the 85% line through the server. The first look at the agents' disks comes soon after a
// start (not an hour later), and a disk past the line shows in the doctor row and as a notice in the agent's DM.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";

/** `df` says 18 of 20 GB are used (90%); anything else the cleanup runs answers nothing. */
class FullRuntime extends FakeRuntime {
  ran: string[][] = [];
  constructor() {
    super();
    // FakeRuntime.exec takes no arguments; this one reads argv (the runtime port passes id and argv).
    Object.assign(this, {
      exec: async (_id: string, argv: readonly string[]) => {
        this.ran.push([...argv]);
        if (argv[0] === "df") return { code: 0, stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/loop7 20971520 ${18 * 1024 * 1024} 1 90% /data\n`, stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    });
  }
}

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

async function start(runtime: FullRuntime, extra: { diskCleanup?: boolean; diskCheckFirstMs?: number }) {
  const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir, disks: { dataGb: 20, browserGb: 2 } });
  const providers = createProviderRegistry();
  providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: (async () => new Response("")) as unknown as typeof fetch }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hostResources: { cpus: 8, memoryMb: 16384 }, ...extra });
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const me = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string };
  return { cookie, csrf: me.csrfToken };
}
const row = async (cookie: string) => ((await (await fetch(`${srv!.url}/api/doctor`, { headers: { cookie } })).json()) as { checks: { code: string; detail?: string }[] }).checks.find((c) => c.code.startsWith("agent-disks."));
const dm = async (cookie: string) => ((await (await fetch(`${srv!.url}/api/conversations/dm-dee/messages`, { headers: { cookie } })).json()) as { messages: { senderId: string; text: string }[] }).messages.filter((m) => m.senderId === "system" && /disk is \d+% full/.test(m.text));
/**
 * The server's stop stops the containers; a message starts Dee's again (a stopped disk is not read, and a busy agent is not
 * cleaned), well before the first look at 1.5 s.
 */
async function wake(s: { cookie: string; csrf: string }) {
  await fetch(`${srv!.url}/api/conversations/dm-dee/messages`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ text: "hi", clientMessageId: `w${Date.now()}` }) });
  await srv!.idle();
}
async function until(ok: () => Promise<boolean>, ms = 6000) { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; }

describe("the 85% line through the server", () => {
  it("after a restart the first look comes soon: the doctor row turns full and the owner is told in the agent's DM", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-diskline-"));
    const runtime = new FullRuntime();
    let s = await start(runtime, { diskCheckFirstMs: 60 * 60 * 1000 });
    await fetch(`${srv!.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ name: "Dee", providerId: "claude" }) });
    await srv!.idle();
    expect((await row(s.cookie))?.code).toBe("agent-disks.ok"); // nothing looked at yet
    await srv!.stop(); srv = undefined;
    s = await start(runtime, { diskCheckFirstMs: 1500 }); await wake(s);
    expect(await until(async () => (await row(s.cookie))?.code === "agent-disks.full")).toBe(true);
    expect((await row(s.cookie))?.detail).toBe("past 85% full: Dee (90%)");
    expect(await dm(s.cookie)).toHaveLength(1);
    expect(runtime.ran.some((a) => a.includes("find"))).toBe(true); // a first cleanup ran too (none was recorded)
  });

  it("off: the line and the notice still come, and nothing in the container is cleaned", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-diskline-"));
    const runtime = new FullRuntime();
    let s = await start(runtime, { diskCheckFirstMs: 60 * 60 * 1000 });
    await fetch(`${srv!.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ name: "Dee", providerId: "claude" }) });
    await srv!.idle();
    await srv!.stop(); srv = undefined;
    s = await start(runtime, { diskCleanup: false, diskCheckFirstMs: 1500 }); await wake(s);
    expect(await until(async () => (await row(s.cookie))?.code === "agent-disks.full")).toBe(true);
    expect(await dm(s.cookie)).toHaveLength(1);
    expect(runtime.ran.filter((a) => a.includes("find") || a.includes("rm"))).toEqual([]);
  });
});
