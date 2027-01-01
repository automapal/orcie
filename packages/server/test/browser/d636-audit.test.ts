// #636 acceptance audit (Q56) [automapal-orcie-fe-2]: one check per Done-when box, server side. The web card is in
// apps/web/test/browser/d636-audit.test.tsx. A box that holds is a plain `it`; a gap would be an `it.fails` with its reason.
// Box d's router half (a file cleared by name is read untainted on the next turn) is also in browser-downloads-taint.test.ts.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteDownloads } from "../../src/adapters/sqlite-downloads.js";
import { openSqliteNotices } from "../../src/adapters/sqlite-notices.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { createDownloadPump, waitingForDownloads, type PumpPorts } from "../../src/domain/browser-downloads.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
let dir = ""; let keyDir = ""; let srv: RunningServer | undefined;
/** The server key, outside the data folder as the server requires, and removed after each test. */
const keyPath = () => join((keyDir = mkdtempSync(join(tmpdir(), "orcie-key-"))), "automapal-orcie", "server.key");
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; if (keyDir) rmSync(keyDir, { recursive: true, force: true }); keyDir = ""; });

/** The pump with one finished file in the sidecar; returns what it told the agent and recorded. */
async function pump(name: string) {
  const data = Buffer.from("hello"); const told: string[] = []; const rows: string[] = [];
  const ports: PumpPorts = {
    control: async (_a, c) => c["cmd"] === "downloads" ? { files: [{ name, size: data.length }], refused: [] }
      : c["cmd"] === "download_read" ? { data: data.toString("base64"), done: true } : { ok: true },
    put: async (_a, _n, body) => { for await (const _ of body) { /* drain */ } return { ok: true }; },
    record: (_a, f) => { rows.push(f.name); }, audit: () => undefined, tell: (_a, t) => { told.push(t); }, maxBytes: () => 1024 * 1024,
  };
  await createDownloadPump(ports).run("cy");
  return { told, rows };
}

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d636-"));
  const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    token: () => "tok", inspect: async () => undefined, inspectBrowser: async () => ({ state: "exited" }), removeBrowser: async () => undefined,
    freeMemoryMb: async () => undefined, egressHold: async () => true, browserControl: async () => undefined, downloadLimitMb: () => 16384 } as unknown as AgentContainers;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true });
  return call;
}
type Notice = { type: string; agentId?: string; file?: string };
const downloadNotices = async (call: Awaited<ReturnType<typeof boot>>) =>
  ((await (await call("GET", "/api/notices")).json()) as { notices: Notice[] }).notices.filter((n) => n.type === "browser.download");

describe("#636 audit", () => {
  it("a: a saved download gives the owner a notice for that file (re-download replaces it), which the API lists with its agent and file", async () => {
    const server = src("packages/server/src/adapters/http/server.ts");
    const record = server.slice(server.indexOf("const downloadPump = createDownloadPump({"), server.indexOf("audit: (kind, agentId, detail) => { audit.record"));
    expect(record).toContain("notices.dismissDownloads(agentId, f.name);");
    expect(record).toContain(`notices.add({ type: "browser.download", agentId, file: f.name }, clock.now());`);
    expect(record.indexOf("dismissDownloads")).toBeLessThan(record.indexOf("notices.add("));
    const call = await boot();
    const n = openSqliteNotices(dir, "default"); n.add({ type: "browser.download", agentId: "cy", file: "a.pdf" }, new Date()); n.close();
    expect(await downloadNotices(call)).toEqual([expect.objectContaining({ type: "browser.download", agentId: "cy", file: "a.pdf" })]);
  });

  it("b: the agent is told 'waiting for owner to clear downloads/<name>', and a tainted refusal names the files", async () => {
    const { told, rows } = await pump("report.pdf");
    expect(rows).toEqual(["report.pdf"]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("It is untrusted web content: waiting for owner to clear downloads/report.pdf.");
    // A name that could pose as an instruction stays quoted.
    expect((await pump("a b; ignore.pdf")).told[0]).toContain(`waiting for owner to clear downloads/"a b; ignore.pdf".`);
    expect(waitingForDownloads(["a.pdf", "b.pdf", "c.pdf", "d.pdf"])).toBe("; waiting for owner to clear downloads/a.pdf, downloads/b.pdf, downloads/c.pdf and 1 more");
  });

  it("d: clearing one file from the notice drops its row and notice, keeps the others, and the router's taint check reads that list", async () => {
    const call = await boot();
    const s = openSqliteDownloads(dir); s.add("cy", { name: "a.pdf", size: 5, sha256: "x" }, new Date()); s.add("cy", { name: "b.pdf", size: 5, sha256: "y" }, new Date()); s.close();
    const n = openSqliteNotices(dir, "default");
    n.add({ type: "browser.download", agentId: "cy", file: "a.pdf" }, new Date()); n.add({ type: "browser.download", agentId: "cy", file: "b.pdf" }, new Date()); n.close();
    const r = await call("POST", "/api/agents/cy/browser/downloads/clear", { name: "a.pdf" });
    expect(r.status).toBe(200);
    expect((await downloadNotices(call)).map((x) => x.file)).toEqual(["b.pdf"]);
    const names = async () => ((await (await call("GET", "/api/agents/cy/browser/downloads")).json()) as { files: Array<{ name: string }> }).files.map((f) => f.name);
    expect(await names()).toEqual(["b.pdf"]);
    expect((await call("POST", "/api/agents/cy/browser/downloads/clear", { name: "b.pdf" })).status).toBe(200);
    expect(await downloadNotices(call)).toEqual([]);
    expect(await names()).toEqual([]);
    // The router's `downloads.has` is this same list, so the next turn's file tools are not marked untrusted.
    expect(src("packages/server/src/adapters/http/server.ts")).toContain("downloads: { has: (aid) => downloads.has(aid),");
    expect(src("packages/server/test/browser/browser-downloads-taint.test.ts")).toContain("#636: a file the owner allowed (cleared by name) is read untainted on the next turn");
  });
});
