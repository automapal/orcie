import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteDownloads } from "../../src/adapters/sqlite-downloads.js";
import { openSqliteNotices } from "../../src/adapters/sqlite-notices.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

// #568: the owner's Downloads routes: list, Clear (deletes via the agent service, lifts the taint, audited) and the per-file cap.
let dir = ""; let srv: RunningServer | undefined; let svc: Server | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; svc?.close(); svc = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot(agentUp: boolean) {
  dir = mkdtempSync(join(tmpdir(), "orcie-dlr-"));
  const seen: string[] = [];
  let port = 1;
  if (agentUp) {
    svc = createServer((rq, rs) => { seen.push(`${rq.method} ${rq.url} ${rq.headers.authorization}`); rs.setHeader("content-type", "application/json"); rs.end(JSON.stringify({ removed: 2 })); });
    await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
    port = (svc.address() as { port: number }).port;
  }
  const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    token: () => "tok", inspect: async () => (agentUp ? { hostPort: port } : undefined), inspectBrowser: async () => ({ state: "exited" }), removeBrowser: async () => undefined,
    freeMemoryMb: async () => undefined, egressHold: async () => true, browserControl: async () => undefined, downloadLimitMb: () => 16384 } as unknown as AgentContainers;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true });
  const seed = () => { const s = openSqliteDownloads(dir); s.add("cy", { name: "a.pdf", size: 5, sha256: "x" }, new Date()); s.close(); };
  return { call, seen, seed };
}

describe("browser downloads routes (#568)", () => {
  it("lists, clears through the agent service, and audits", async () => {
    const { call, seen, seed } = await boot(true);
    seed();
    const l = (await (await call("GET", "/api/agents/cy/browser/downloads")).json()) as { files: Array<{ name: string }>; maxMb: number };
    expect(l.files.map((f) => f.name)).toEqual(["a.pdf"]); expect(l.maxMb).toBe(100);
    expect((await call("POST", "/api/agents/cy/browser/downloads/clear", { x: 1 })).status).toBe(400);
    const c = await call("POST", "/api/agents/cy/browser/downloads/clear", {});
    expect(c.status).toBe(200);
    expect(seen).toEqual(["DELETE /downloads Bearer tok"]);
    expect(((await (await call("GET", "/api/agents/cy/browser/downloads")).json()) as { files: unknown[] }).files).toEqual([]);
    expect(JSON.stringify(await (await call("GET", "/api/audit")).json())).toContain("browser.downloads_cleared");
  });
  it("#636: {name} allows the agent to read one file: its row goes, the file stays (no agent call), audited", async () => {
    const { call, seen, seed } = await boot(true);
    seed();
    for (const bad of [{ name: 5 }, { name: "" }, { name: "a.pdf", x: 1 }]) expect((await call("POST", "/api/agents/cy/browser/downloads/clear", bad)).status).toBe(400);
    expect((await call("POST", "/api/agents/cy/browser/downloads/clear", { name: "b.pdf" })).status).toBe(404);
    const c = await call("POST", "/api/agents/cy/browser/downloads/clear", { name: "a.pdf" });
    expect(c.status).toBe(200); expect(await c.json()).toEqual({ removed: 1 });
    expect(seen).toEqual([]);
    expect(((await (await call("GET", "/api/agents/cy/browser/downloads")).json()) as { files: unknown[] }).files).toEqual([]);
    expect(JSON.stringify(await (await call("GET", "/api/audit")).json())).toContain("browser.download_allowed");
  });
  it("#636: laying off the agent dismisses its download notices", async () => {
    const { call, seed } = await boot(true);
    seed();
    const n = openSqliteNotices(dir, "default"); n.add({ type: "browser.download", agentId: "cy", file: "a.pdf" }, new Date()); n.close();
    const open = async () => ((await (await call("GET", "/api/notices")).json()) as { notices: Array<{ type: string }> }).notices.filter((x) => x.type === "browser.download");
    expect(await open()).toHaveLength(1);
    expect((await call("POST", "/api/agents/cy/layoff", { confirm: "Cy" })).status).toBe(200);
    expect(await open()).toEqual([]);
  });
  it("keeps the list (and so the taint) when the agent's storage can't be reached", async () => {
    const { call, seed } = await boot(false);
    seed();
    expect((await call("POST", "/api/agents/cy/browser/downloads/clear", {})).status).toBe(502);
    expect(((await (await call("GET", "/api/agents/cy/browser/downloads")).json()) as { files: unknown[] }).files).toHaveLength(1);
  });
  it("the cap: default, set, validated, audited; unknown agent is 404", async () => {
    const { call } = await boot(false);
    expect(((await (await call("GET", "/api/browser/download-cap")).json()) as { maxMb: number }).maxMb).toBe(100);
    for (const bad of [0, -1, 1.5, 16385, "9", null]) expect((await call("PUT", "/api/browser/download-cap", { maxMb: bad })).status).toBe(400);
    const over = await call("PUT", "/api/browser/download-cap", { maxMb: 20000 });
    expect(await over.json()).toEqual({ error: "maxMb must be a whole number from 1 to 16384 (the browser disk)", code: "bad_cap", limitMb: 16384 });
    expect((await call("PUT", "/api/browser/download-cap", { maxMb: 250 })).status).toBe(200);
    expect(await (await call("GET", "/api/browser/download-cap")).json()).toEqual({ maxMb: 250, limitMb: 16384 });
    // #633: a 15 GB file fits under a browser disk of 16 GB
    expect(await (await call("PUT", "/api/browser/download-cap", { maxMb: 15360 })).json()).toEqual({ maxMb: 15360, limitMb: 16384 });
    expect(JSON.stringify(await (await call("GET", "/api/audit")).json())).toContain("browser.download_cap");
    expect((await call("GET", "/api/agents/nobody/browser/downloads")).status).toBe(404);
  });
});
