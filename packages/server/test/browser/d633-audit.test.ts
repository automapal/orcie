// [automapal-orcie-be] Audit of #633 (download cap: a web control, a bound from the browser disk, streaming to disk).
// One test per criterion of the issue; a criterion that holds is a plain `it`, a gap would be an `it.fails` with its reason.
// Evidence not in this file: no real 15 GB download was run. The "done when" is checked by parts instead: a declared 15 GB file
// passes a 15360 MB cap in the pump, the agent streams (the file grows on disk while the body is still being sent), and the
// volume's free space stops a file that doesn't fit (507 quota, nothing left behind).
// The server key lives in the test's own temp folder outside the data folder (not test-support keyPath()), removed after each test.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentService } from "@orcie/agent/service";
import { toolAllowed, withDecide, type TurnFn } from "@orcie/agent/claude";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createAgentContainers, type AgentContainers } from "../../src/domain/agent-containers.js";
import { capText, createDownloadPump, type PumpPorts } from "../../src/domain/browser-downloads.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const MB = 1024 * 1024; const GB = 1024 * MB;
const TOKEN = "t".repeat(32);

let dir = ""; let keyDir = ""; let srv: RunningServer | undefined; let svc: Server | undefined;
/** The server key, outside the data folder as the server requires, and removed after each test. */
const keyPath = () => join((keyDir = mkdtempSync(join(tmpdir(), "orcie-key-"))), "automapal-orcie", "server.key");
afterEach(async () => { await srv?.stop(); srv = undefined; svc?.close(); svc = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; if (keyDir) rmSync(keyDir, { recursive: true, force: true }); keyDir = ""; });

/** The real agent service on a loopback port, writing downloads under a temp folder. */
async function agent() {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "orcie-d633-")); // the service refuses a downloads folder reached through a link
  const downloads = join(dir, "agent-storage", "downloads"); mkdirSync(join(dir, "agent-storage"));
  const runner: TurnFn = async function* () { /* no turns */ };
  svc = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), downloadsDir: downloads });
  await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
  return { downloads, port: (svc.address() as AddressInfo).port };
}

/** A PUT /downloads/<name>?max= the way the server sends one; `send` writes the body and may wait between chunks. */
function put(port: number, name: string, max: number, send: (w: (b: Buffer) => Promise<void>) => Promise<void>, declared?: number) {
  return new Promise<{ status: number; body: { code?: string; error?: string; path?: string } }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: "PUT", path: `/downloads/${encodeURIComponent(name)}?max=${max}`,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/octet-stream", ...(declared !== undefined ? { "content-length": String(declared) } : {}) } }, (res) => {
      const parts: Buffer[] = []; res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(parts).toString() || "{}") }));
    });
    req.on("error", () => { /* the service closes after a refusal; the response above still arrives */ });
    const w = (b: Buffer) => new Promise<void>((r) => { if (req.destroyed) return r(); req.write(b, () => r()); });
    req.flushHeaders(); // a declared size with no body yet: the headers alone must reach the service
    send(w).then(() => { if (declared === undefined) req.end(); }, reject);
  });
}

const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); return ok(); };

describe("#633 audit", () => {
  it("1: Settings > Browser has the cap control in en and zh-CN, calls the API, and the refusal says where to raise it", () => {
    expect(src("apps/web/src/SettingsPage.tsx")).toMatch(/browser: \(\) => <BrowserSettingsSection /);
    const ui = src("apps/web/src/BrowserSettingsSection.tsx");
    const keys = ["cap", "capSave", "capHint", "capRange", "capSaved"].map((k) => `settings.browser.${k}`);
    for (const k of keys) expect(ui).toContain(`"${k}"`);
    for (const lang of ["en", "zh-CN"]) {
      const t = JSON.parse(src(`apps/web/src/i18n/${lang}.json`)) as Record<string, string>;
      for (const k of keys) expect(t[k], `${lang} ${k}`).toBeTruthy();
    }
    const api = src("apps/web/src/api.ts");
    expect(api).toContain(`"GET", "/api/browser/download-cap"`); expect(api).toContain(`"PUT", "/api/browser/download-cap"`);
    expect(capText(100 * MB, 16384 * MB)).toBe("over the 100 MB per-file cap; ask the owner to raise it in Settings > Browser (up to 16384 MB)");
  });

  it("2: the cap's max is the agent's browser disk, not a fixed 10 GB: 16 GB disk takes 15360 MB and refuses 16385", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d633-"));
    const containers = createAgentContainers({ runtime: new FakeRuntime(), credentials: openFileCredentials(dir, "default"), image: "orcie-agent:1", dataDir: dir,
      disks: { dataGb: 40, browserGb: 16 } });
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: true, serverKeyPath: keyPath() });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const cap = async (method: string, body?: unknown) => {
      const r = await fetch(`${srv!.url}/api/browser/download-cap`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as { maxMb?: number; limitMb?: number; code?: string } };
    };
    expect((await cap("GET")).body.limitMb).toBe(16384);
    expect(await cap("PUT", { maxMb: 15360 })).toEqual({ status: 200, body: { maxMb: 15360, limitMb: 16384 } }); // over the old 10240
    expect(await cap("PUT", { maxMb: 16385 })).toMatchObject({ status: 400, body: { code: "bad_cap", limitMb: 16384 } });
  });

  it("3: a download streams to disk in chunks; the cap and the volume's free space stop it with nothing left behind", async () => {
    // The server's side reads the sidecar in chunks and hands the agent a stream, never the whole file; a declared 15 GB file
    // under a 15360 MB cap is passed on with that cap, not refused.
    let maxPart = 0; const puts: Array<{ name: string; size: number; max: number }> = [];
    const ports: PumpPorts = {
      control: async (_a, c) => c["cmd"] === "downloads" ? { files: [{ name: "takeout-1.tgz", size: 15 * GB }], refused: [] }
        : c["cmd"] === "download_read" ? { data: Buffer.alloc(Math.min(Number(c["len"]), 3 * MB), 1).toString("base64"), done: true } : { ok: true },
      put: async (_a, name, body, size, max) => { for await (const b of body) maxPart = Math.max(maxPart, b.length); puts.push({ name, size, max }); return { ok: true }; },
      record: () => {}, audit: () => {}, tell: () => {}, maxBytes: () => 15360 * MB, chunk: MB, limitBytes: () => 16384 * MB,
    };
    await createDownloadPump(ports).run("ag");
    expect(puts).toEqual([{ name: "takeout-1.tgz", size: 15 * GB, max: 15360 * MB }]); expect(maxPart).toBeLessThanOrEqual(MB);

    // The agent writes as it receives: the file is on disk, growing, while the body is still being sent.
    const { downloads, port } = await agent();
    const f = join(downloads, "part.bin"); const seen: number[] = [];
    const ok = await put(port, "part.bin", 8 * MB, async (w) => {
      for (let i = 1; i <= 3; i++) { await w(Buffer.alloc(MB, i)); expect(await until(() => existsSync(f) && statSync(f).size >= i * MB)).toBe(true); seen.push(statSync(f).size); }
    });
    expect(ok.status).toBe(200); expect(seen).toEqual([MB, 2 * MB, 3 * MB]); expect(statSync(f).size).toBe(3 * MB);

    // Over the cap mid-stream: 413, and the partial file is deleted.
    const big = await put(port, "over.bin", 2 * MB, async (w) => { for (let i = 0; i < 4; i++) await w(Buffer.alloc(MB)); });
    expect(big).toMatchObject({ status: 413, body: { code: "too_large" } });
    // The quota stop: a file bigger than the volume's free space, under a cap that lets it by, is refused as quota before a byte lands.
    const huge = await put(port, "huge.bin", 2 ** 52, async () => {}, 2 ** 51);
    expect(huge).toMatchObject({ status: 507, body: { code: "quota", error: "would pass your storage quota" } });
    expect(readdirSync(downloads)).toEqual(["part.bin"]);
  });

  it("extra: a file over the cap from a URL asks the owner once; approved, the same URL's file lands past the cap and the grant is used up", async () => {
    const { downloads, port } = await agent();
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
      token: () => TOKEN, inspect: async () => ({ hostPort: port }), inspectBrowser: async () => ({ state: "running" }), downloadLimitMb: () => 16384,
      browserControl: async (_id: string, c: Record<string, unknown>) => control(c) } as unknown as AgentContainers;
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers, browserAvailable: true, serverKeyPath: keyPath() });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cy = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
    expect((await call("PUT", "/api/browser/download-cap", { maxMb: 1 })).status).toBe(200);
    let n = 0;
    const turn = async () => {
      fake.script([{ text: "done", tools: [{ name: "browser_navigate", args: {}, end: "ok" }] }]);
      expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBe(201);
      await srv!.idle(); await srv!.idle();
    };
    const requests = async (q = "") => ((await (await call("GET", `/api/requests${q}`)).json()) as { requests: Array<{ id: number; title: string; grant?: { used: boolean } }> }).requests;
    const iso = Buffer.alloc(3 * MB, 5); const url = "https://mirror.example/big.iso";

    files.set("big.iso", iso); urls.set("big.iso", url); await turn();
    files.set("big.iso", iso); await turn(); // refused again before the owner answers: no second ask
    const open = await requests();
    expect(open.map((r) => r.title)).toEqual(["Allow big.iso (3.0 MB) from mirror.example?"]);
    expect(existsSync(join(downloads, "big.iso"))).toBe(false);
    expect((await call("POST", `/api/requests/${open[0]!.id}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();

    files.set("big.iso", iso); await turn();
    expect(readFileSync(join(downloads, "big.iso")).equals(iso)).toBe(true);
    const log = JSON.stringify(await (await call("GET", "/api/audit")).json());
    for (const k of ["browser.download_asked", "browser.download_allowed", "browser.download_allowance_used"]) expect(log).toContain(k);
    expect((await requests("?state=all")).find((r) => r.id === open[0]!.id)?.grant?.used).toBe(true);
    files.set("big2.iso", iso); urls.set("big2.iso", url); await turn();
    expect(existsSync(join(downloads, "big2.iso"))).toBe(false);
  });
});
