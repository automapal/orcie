// #568 audit (Q68, "browser downloads land in the agent's storage as untrusted files"): one test per criterion of the issue; a
// criterion that holds is a plain `it`, a gap is an `it.fails` whose title starts "GAP:". The end-to-end run uses the real agent
// service on loopback (it writes downloads/<name>) and a fake sidecar answering the hand-off commands as main.mjs does.
// Not covered here: a real Chromium download (the sidecar's CDP wiring is checked in its source) and a real unzip (the shell is a
// scripted Bash call; the rule taints any file/shell call while downloads are present, so what the shell runs doesn't matter).
// Criterion 5's "list in the agent's files" is the Downloads section of the browser panel (spec 08), not a separate files view.
// Author: [automapal-orcie-be]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentService } from "@orcie/agent/service";
import { toolAllowed, withDecide, type TurnFn } from "@orcie/agent/claude";
import { createDownloads } from "@orcie/browser/downloads";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { BROWSER_NOTE } from "../../src/domain/profile.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const TOKEN = "t".repeat(32);
const MB = 1024 * 1024;
const URL_ZIP = "https://takeout.example/export.zip";

let dir = ""; let keyDir = ""; let srv: RunningServer | undefined; let svc: Server | undefined;
/** The server key, outside the data folder as the server requires, and removed after each test. */
const keyPath = () => join((keyDir = mkdtempSync(join(tmpdir(), "orcie-key-"))), "automapal-orcie", "server.key");
afterEach(async () => { await srv?.stop(); srv = undefined; svc?.close(); svc = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = ""; keyDir = ""; });
const fresh = () => (dir = mkdtempSync(join(realpathSync(tmpdir()), "orcie-d568-")));

/** The real agent service writing downloads/ in a temp agent storage, a fake sidecar, and a server with an owner session. */
async function boot() {
  fresh();
  const storage = join(dir, "agent-storage"); mkdirSync(storage);
  const runner: TurnFn = async function* () { /* no turns run in the agent service here */ };
  svc = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), downloadsDir: join(storage, "downloads") });
  await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
  const port = (svc.address() as AddressInfo).port;
  const files = new Map<string, Buffer>(); const urls = new Map<string, string>();
  const control = async (c: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
    const name = String(c["name"]);
    if (c["cmd"] === "downloads") return { files: [...files].map(([n, b]) => ({ name: n, size: b.length, ...(urls.has(n) ? { url: urls.get(n) } : {}) })), refused: [] };
    if (c["cmd"] === "download_limits") return { maxBytes: c["maxBytes"], allowed: (c["allow"] as unknown[]).length };
    if (c["cmd"] === "download_read") { const b = files.get(name); if (!b) return { error: "unknown file" }; const off = Number(c["offset"]), len = Number(c["len"]); return { data: b.subarray(off, off + len).toString("base64"), done: off + len >= b.length }; }
    if (c["cmd"] === "download_drop") { files.delete(name); return { ok: true }; }
    return undefined;
  };
  const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => 8192, egressHold: async () => true,
    token: () => TOKEN, inspect: async () => ({ hostPort: port }), inspectBrowser: async () => ({ state: "running" }),
    browserControl: async (_id: string, c: Record<string, unknown>) => control(c) } as unknown as AgentContainers;
  const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers, browserAvailable: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const ag = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
  expect((await call("PUT", "/api/browser/download-cap", { maxMb: 1 })).status).toBe(200);
  let n = 0;
  type Msg = { text: string; tainted?: boolean };
  const texts = async () => ((await (await call("GET", `/api/conversations/${ag.dmId}/messages`)).json()) as { messages: Msg[] }).messages;
  /** One turn calling `tool`; returns the agent's reply and every text the agent was told during it. */
  const turn = async (tool: string) => {
    const before = (await texts()).length;
    fake.script([{ text: "done", tools: [{ name: tool, args: {}, end: "ok" }] }]);
    expect((await call("POST", `/api/conversations/${ag.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBe(201);
    await srv!.idle(); await srv!.idle();
    const all = await texts();
    return { reply: all.filter((m) => m.text === "done").at(-1)!, told: [...all.slice(before).map((m) => m.text)] };
  };
  return { storage, files, urls, call, ag, turn, port };
}

/** A PUT /downloads/<name> the way the server sends one, with a declared size and no body (the quota is checked on the header). */
function declare(port: number, name: string, max: number, declared: number) {
  return new Promise<{ status: number; body: { code?: string; error?: string } }>((resolve) => {
    const req = request({ host: "127.0.0.1", port, method: "PUT", path: `/downloads/${encodeURIComponent(name)}?max=${max}`,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/octet-stream", "content-length": String(declared) } }, (res) => {
      const parts: Buffer[] = []; res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(parts).toString() || "{}") }));
    });
    req.on("error", () => { /* the service closes after a refusal; the response still arrives */ });
    req.flushHeaders();
  });
}

describe("#568 audit: browser downloads land in the agent's storage as untrusted files", () => {
  it("(1) the sidecar allows downloads (allowAndName into a part folder, not denied) and cancels a file over the per-file cap, known or streamed", () => {
    const main = src("packages/browser/src/main.mjs");
    expect(main).toMatch(/Browser\.setDownloadBehavior", \{ behavior: "allowAndName"/);
    expect(main).not.toMatch(/behavior: "deny"/);
    fresh(); const saved = join(dir, "saved"); const part = join(dir, ".part"); mkdirSync(saved); mkdirSync(part);
    const cancelled: string[] = []; const refused: Array<{ name: string; reason: string }> = []; const ok: Array<{ name: string; size: number }> = [];
    const d = createDownloads({ dir: saved, partDir: part, maxBytes: 10, cancel: (g: string) => { cancelled.push(g); }, onRefused: (r: { name: string; reason: string }) => refused.push(r), onSaved: (s: { name: string; size: number }) => ok.push(s) });
    d.begin({ guid: "g1", suggestedFilename: "big.zip", url: "https://x.example/big.zip" }); d.progress({ guid: "g1", totalBytes: 11, receivedBytes: 0, state: "inProgress" });
    d.begin({ guid: "g2", suggestedFilename: "stream.bin" }); d.progress({ guid: "g2", totalBytes: 0, receivedBytes: 11, state: "inProgress" });
    writeFileSync(join(part, "g3"), "12345"); d.begin({ guid: "g3", suggestedFilename: "../small.txt" }); d.progress({ guid: "g3", totalBytes: 5, receivedBytes: 5, state: "completed" });
    expect(cancelled).toEqual(["g1", "g2"]);
    expect(refused.map((r) => [r.name, r.reason])).toEqual([["big.zip", "over_cap"], ["stream.bin", "over_cap"]]);
    expect(ok).toEqual([{ name: "small.txt", size: 5 }]); expect(readdirSync(saved)).toEqual(["small.txt"]);
  });

  it("(2)(5) a finished download is copied to downloads/<name> in the agent's storage and listed for the owner with name, size, type and source URL", async () => {
    const { storage, files, urls, call, ag, turn } = await boot();
    const zip = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 13) & 0xff));
    files.set("export.zip", zip); urls.set("export.zip", URL_ZIP);
    await turn("browser_navigate");
    expect(readFileSync(join(storage, "downloads", "export.zip")).equals(zip)).toBe(true);
    expect(files.size).toBe(0); // the sidecar's copy is dropped after the hand-off
    const list = (await (await call("GET", `/api/agents/${ag.id}/browser/downloads`)).json()) as { files: Array<Record<string, unknown>> };
    expect(list.files).toEqual([expect.objectContaining({ name: "export.zip", size: zip.length, type: "application/zip", url: URL_ZIP })]);
    expect(src("apps/web/src/browser/BrowserPanel.tsx")).toMatch(/<DownloadsSection/);
  });

  it("(3) Done when: the zip saved in one turn, a later shell turn is tainted; a platform-only turn isn't; the owner's Clear lifts it", async () => {
    const { files, call, ag, turn } = await boot();
    expect((await turn("Bash")).reply.tainted ?? false).toBe(false);
    files.set("export.zip", Buffer.alloc(1000, 7));
    await turn("browser_navigate");
    for (const t of ["Bash", "Read"]) expect((await turn(t)).reply.tainted, t).toBe(true);
    expect((await turn("mcp__orcie__remember")).reply.tainted ?? false).toBe(false);
    expect((await call("POST", `/api/agents/${ag.id}/browser/downloads/clear`, {})).status).toBe(200);
    expect((await turn("Bash")).reply.tainted ?? false).toBe(false);
  });

  it("(4) the agent is told it saved downloads/<name> with its size, untrusted; the browser tool text says the same", async () => {
    const { files, turn } = await boot();
    files.set("export.zip", Buffer.alloc(2048, 1));
    const { told } = await turn("browser_navigate");
    expect(told.some((t) => t.includes(`saved a download, file name "export.zip"`) && t.includes("in downloads/ (2.0 KB)") && t.includes("untrusted web content"))).toBe(true);
    expect(BROWSER_NOTE).toContain("files the browser saves go to downloads/ in your storage and are untrusted web content");
    expect(BROWSER_NOTE).not.toContain("are not in your storage and you cannot open them");
  });

  // Met (Q116): the saved line gives the type and the quoted source URL, as the owner's list has them. [automapal-orcie-be-4]
  it("(2) the agent is told the download's type and source URL, as the owner's list has them", async () => {
    const { files, urls, turn } = await boot();
    files.set("export.zip", Buffer.alloc(2048, 1)); urls.set("export.zip", URL_ZIP);
    const { told } = await turn("browser_navigate");
    const line = told.find((t) => t.includes(`saved a download, file name "export.zip"`));
    expect(line).toBeDefined();
    expect(line).toContain("application/zip");
    expect(line).toContain(URL_ZIP);
  });

  it("(5) each download is audited: browser.download_saved with its name, and browser.download_refused for one over the cap", async () => {
    const { files, call, turn } = await boot();
    files.set("a.pdf", Buffer.alloc(10, 1)); files.set("huge.bin", Buffer.alloc(MB + 1));
    await turn("browser_navigate");
    const entries = ((await (await call("GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries;
    expect(entries.filter((e) => e.kind === "browser.download_saved").map((e) => e.detail ?? "").join()).toContain("a.pdf");
    expect(entries.filter((e) => e.kind === "browser.download_refused").map((e) => e.detail ?? "").join()).toContain("huge.bin");
  });

  it("Done when: a download over the cap is refused with a clear message and never written; one past the storage quota gets 507", async () => {
    const { storage, files, turn, port } = await boot();
    files.set("huge.bin", Buffer.alloc(MB + 1));
    const { told } = await turn("browser_navigate");
    expect(told.some((t) => t.includes(`download refused, file name "huge.bin"`) && t.includes("over the 1 MB per-file cap; ask the owner to raise it in Settings > Browser"))).toBe(true);
    expect(existsSync(join(storage, "downloads", "huge.bin"))).toBe(false);
    expect(await declare(port, "disk.bin", 2 ** 52, 2 ** 51)).toMatchObject({ status: 507, body: { code: "quota", error: "would pass your storage quota" } });
    expect(existsSync(join(storage, "downloads", "disk.bin"))).toBe(false);
  });
});
