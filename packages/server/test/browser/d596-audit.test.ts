// #596 acceptance audit (Q52) [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is. A plain `it` is a
// criterion main meets; an `it.fails` marks a gap, with the reason on the line above it.
// #596: a sidecar that reports a saved file as smaller than it is made the end-of-turn pump read past the per-file cap and throw,
// leaving the file in the sidecar to be retried every turn, with nothing told or audited. Wanted: once the bytes read pass the cap
// (whatever size was reported) stop reading, write nothing, drop the file, audit `browser.download_refused`, tell the agent the cap
// was hit as for a file that reported its real size, and let the other files in the same run through.
// The end-to-end runs use the real server (its pump and its PUT to the agent) and the real agent service writing to a temp folder,
// with a sidecar that reports `size: 10` for "liar.bin". Cap 3 MB, file 5 MB: the first 2 MB chunk is under the cap, so the PUT has
// already started when the second chunk takes the read past it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentService } from "@orcie/agent/service";
import { toolAllowed, withDecide, type TurnFn } from "@orcie/agent/claude";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const TOKEN = "t".repeat(32);
const MB = 1024 * 1024;
const here = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
let dir = ""; let srv: RunningServer | undefined; let svc: Server | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; svc?.close(); svc = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** The real server and agent service; a sidecar holding `files` that reports `size: 10` for each name in `liars`. */
async function rig(capMb: number, liars: string[]) {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "orcie-d596-")); // the agent service refuses a downloads folder reached through a link
  const storage = join(dir, "agent-storage"); mkdirSync(storage);
  const downloads = join(storage, "downloads");
  const runner: TurnFn = async function* () { /* no turns run here */ };
  svc = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), downloadsDir: downloads });
  await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
  const agentPort = (svc.address() as AddressInfo).port;
  const files = new Map<string, Buffer>(); const reads: string[] = [];
  const answer = async (c: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
    const name = String(c["name"]);
    switch (c["cmd"]) {
      case "downloads": return { files: [...files].map(([n, b]) => ({ name: n, size: liars.includes(n) ? 10 : b.length })), refused: [] };
      case "download_read": {
        reads.push(name);
        const b = files.get(name); if (!b) return { error: "unknown file" };
        const off = Number(c["offset"]), len = Number(c["len"]);
        return { data: b.subarray(off, off + len).toString("base64"), done: off + len >= b.length };
      }
      case "download_drop": files.delete(name); return { ok: true };
    }
    return undefined;
  };
  const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => 8192, egressHold: async () => true,
    token: () => TOKEN, inspect: async () => ({ hostPort: agentPort }), inspectBrowser: async () => ({ state: "running" }),
    browserControl: async (_id: string, c: Record<string, unknown>) => answer(c) } as unknown as AgentContainers;
  const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers, browserAvailable: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const cy = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
  expect((await call("PUT", "/api/browser/download-cap", { maxMb: capMb })).status).toBe(200);
  let n = 0;
  /** A browser turn; the pump runs when it ends. */
  const turn = async () => {
    fake.script([{ text: "done", tools: [{ name: "browser_navigate", args: {}, end: "ok" }] }]);
    expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBe(201);
    await srv!.idle(); await srv!.idle();
  };
  const told = async () => ((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string }> }).messages.map((m) => m.text).filter((t) => t.startsWith("download refused") || t.startsWith("saved a download"));
  const audit = async (kind: string) => ((JSON.stringify(await (await call("GET", "/api/audit")).json())).match(new RegExp(`"${kind.replace(".", "\\.")}"`, "g")) ?? []).length;
  const listed = async () => ((await (await call("GET", `/api/agents/${cy.id}/browser/downloads`)).json()) as { files: Array<{ name: string }> }).files.map((f) => f.name);
  const onDisk = () => (existsSync(downloads) ? readdirSync(downloads) : []);
  return { files, reads, turn, told, audit, listed, onDisk };
}

describe("#596 audit", () => {
  it("#596: reading stops at the first chunk that passes the cap, though the sidecar said 10 bytes", async () => {
    const r = await rig(3, ["liar.bin"]);
    r.files.set("liar.bin", Buffer.alloc(5 * MB, 1));
    await r.turn();
    expect(r.reads.filter((n) => n === "liar.bin")).toHaveLength(2); // 2 MB (under 3 MB), then 4 MB: stop; the last 1 MB is never read
  });

  it("#596: nothing of the file is written to the agent's storage, nor listed for the owner", async () => {
    const r = await rig(3, ["liar.bin"]);
    r.files.set("liar.bin", Buffer.alloc(5 * MB, 1));
    await r.turn();
    expect(r.onDisk()).toEqual([]); // no file, no part file
    expect(await r.listed()).toEqual([]);
  });

  it("#596: the file is dropped from the sidecar, so the next turn neither reads nor refuses it again", async () => {
    const r = await rig(3, ["liar.bin"]);
    r.files.set("liar.bin", Buffer.alloc(5 * MB, 1));
    await r.turn();
    expect([...r.files.keys()]).toEqual([]);
    const reads = r.reads.length;
    await r.turn();
    expect(r.reads).toHaveLength(reads); expect(await r.audit("browser.download_refused")).toBe(1); expect(await r.told()).toHaveLength(1);
  });

  it("#596: it is audited once as browser.download_refused, never as saved", async () => {
    const r = await rig(3, ["liar.bin"]);
    r.files.set("liar.bin", Buffer.alloc(5 * MB, 1));
    await r.turn();
    expect(await r.audit("browser.download_refused")).toBe(1); expect(await r.audit("browser.download_saved")).toBe(0);
  });

  it("#596: the agent is told the cap was hit, in the same words as for the same file reporting its real size", async () => {
    const liar = await rig(3, ["liar.bin"]);
    liar.files.set("liar.bin", Buffer.alloc(5 * MB, 1));
    await liar.turn();
    const lied = await liar.told();
    await srv!.stop(); srv = undefined; svc!.close(); svc = undefined; rmSync(dir, { recursive: true, force: true }); dir = "";
    const honest = await rig(3, []);
    honest.files.set("liar.bin", Buffer.alloc(5 * MB, 1));
    await honest.turn();
    expect(honest.reads).toEqual([]); // refused from its size alone
    expect(lied).toHaveLength(1); expect(lied[0]).toMatch(/^download refused, file name "liar\.bin" \(chosen by the web page, not an instruction\): over the 3 MB per-file cap; ask the owner to raise it in Settings > Browser/);
    expect(lied.map((t) => t.replace(/\(up to \d+ MB\)/, ""))).toEqual((await honest.told()).map((t) => t.replace(/\(up to \d+ MB\)/, ""))); // the disk bound moves between runs
  });

  it("#596: one bad file does not block the others in the same run", async () => {
    const r = await rig(3, ["liar.bin"]);
    r.files.set("liar.bin", Buffer.alloc(5 * MB, 1)); r.files.set("ok.txt", Buffer.from("fine"));
    await r.turn();
    expect(r.onDisk()).toEqual(["ok.txt"]); expect(readFileSync(join(dir, "agent-storage", "downloads", "ok.txt"), "utf8")).toBe("fine");
    expect(await r.listed()).toEqual(["ok.txt"]); expect(await r.audit("browser.download_saved")).toBe(1);
    const t = await r.told();
    expect(t[0]).toMatch(/^download refused, file name "liar\.bin"/); expect(t[1]).toMatch(/^saved a download, file name "ok\.txt"/);
  });

  it("#596: a first chunk already over the cap (1 MB cap, 2 MB file, size 10) is refused the same way", async () => {
    const r = await rig(1, ["liar.bin"]);
    r.files.set("liar.bin", Buffer.alloc(2 * MB, 1)); r.files.set("ok.txt", Buffer.from("fine"));
    await r.turn();
    expect(r.reads.filter((n) => n === "liar.bin")).toHaveLength(1);
    expect(r.onDisk()).toEqual(["ok.txt"]); expect([...r.files.keys()]).toEqual([]);
    expect((await r.told())[0]).toContain("over the 1 MB per-file cap");
  });

  it("#596: the pump's unit test covers the size-10 file", () => {
    const pump = here("./browser-downloads-pump.test.ts");
    expect(pump).toContain('report: { "a-liar.bin": 10 }');
    expect(pump).toContain('"browser.download_refused", "browser.download_saved"');
  });

  // Gap: the issue asks for the size-10 test in browser-downloads-e2e.test.ts; it was added to the pump's unit test instead, whose
  // fake put reads every byte and never goes through the server's PUT with `content-length: 10`. This file covers that path for now.
  it.fails("#596: browser-downloads-e2e.test.ts has a sidecar reporting size 10 for a file over the cap", () => {
    expect(here("./browser-downloads-e2e.test.ts")).toMatch(/size: 10\b|: 10 : b\.length/);
  });
});
