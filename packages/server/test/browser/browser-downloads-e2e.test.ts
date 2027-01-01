// #568 server side, end to end: a file the browser saved during a turn lands in the agent's storage (the real agent service writes
// it), is listed for the owner with its size and sha256, is audited, and the agent is told it is untrusted. Its next file/shell turn
// is tainted; after the owner's Clear it isn't. A file over the per-file cap is refused with a clear message and never written.
// Author: automapal-orcie-be-3.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { createAgentService } from "@orcie/agent/service";
import { toolAllowed, withDecide, type TurnFn } from "@orcie/agent/claude";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const TOKEN = "t".repeat(32);
const MB = 1024 * 1024;
let dir = ""; let srv: RunningServer | undefined; let svc: Server | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; svc?.close(); svc = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** A sidecar holding saved files, answering the hand-off commands the way packages/browser/src/main.mjs does. Each name in
 * `liars` is listed with `size: 10`, whatever its real size (#596). */
function sidecar(files: Map<string, Buffer>, urls = new Map<string, string>(), liars = new Set<string>()) {
  const cmds: string[] = []; const limits: Array<Record<string, unknown>> = [];
  const answer = async (c: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
    cmds.push(String(c["cmd"]));
    const name = String(c["name"]);
    switch (c["cmd"]) {
      case "downloads": return { files: [...files].map(([n, b]) => ({ name: n, size: liars.has(n) ? 10 : b.length, ...(urls.has(n) ? { url: urls.get(n) } : {}) })), refused: [] };
      case "download_limits": limits.push(c); return { maxBytes: c["maxBytes"], allowed: (c["allow"] as unknown[]).length };
      case "download_read": {
        const b = files.get(name); if (!b) return { error: "unknown file" };
        const off = Number(c["offset"]), len = Number(c["len"]);
        return { data: b.subarray(off, off + len).toString("base64"), done: off + len >= b.length };
      }
      case "download_drop": files.delete(name); return { ok: true };
    }
    return undefined;
  };
  return { cmds, limits, answer };
}

describe("browser downloads land in the agent's storage as untrusted files (#568)", () => {
  it("saves, lists, audits and tells; taints the next shell turn until Clear; refuses a file over the cap", async () => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "orcie-dle2e-")); // the agent service refuses a downloads folder reached through a link; on macOS tmpdir() is /var -> /private/var
    const storage = join(dir, "agent-storage"); mkdirSync(storage);
    const runner: TurnFn = async function* () { /* no turns run here */ };
    svc = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), downloadsDir: join(storage, "downloads") });
    await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
    const agentPort = (svc.address() as AddressInfo).port;

    const zip = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7) & 0xff));
    const files = new Map<string, Buffer>();
    const sc = sidecar(files);
    const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
      startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => 8192, egressHold: async () => true,
      token: () => TOKEN, inspect: async () => ({ hostPort: agentPort }), inspectBrowser: async () => ({ state: "running" }),
      browserControl: async (_id: string, c: Record<string, unknown>) => sc.answer(c) } as unknown as AgentContainers;
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers, browserAvailable: true, serverKeyPath: keyPath() });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cy = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
    expect((await call("PUT", "/api/browser/download-cap", { maxMb: 1 })).status).toBe(200);
    let n = 0;
    const turn = async (tool: string) => {
      fake.script([{ text: "done", tools: [{ name: tool, args: {}, end: "ok" }] }]);
      expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBe(201);
      await srv!.idle();
      const msgs = ((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string; senderId: string; tainted?: boolean }> }).messages;
      return { msgs, reply: msgs.filter((m) => m.text === "done").at(-1)! };
    };

    // Before any download, a shell turn is not tainted.
    expect((await turn("Bash")).reply.tainted ?? false).toBe(false);

    // The browser saves two files during a turn: one under the cap, one over it. The pump runs when the turn ends.
    files.set("export.zip", zip); files.set("huge.bin", Buffer.alloc(MB + 1));
    const { msgs } = await turn("browser_navigate");
    await srv.idle();

    // In the agent's storage: exactly the bytes, nothing for the refused file, and the sidecar has dropped both.
    expect(readFileSync(join(storage, "downloads", "export.zip")).equals(zip)).toBe(true);
    expect(existsSync(join(storage, "downloads", "huge.bin"))).toBe(false);
    expect(readdirSync(join(storage, "downloads"))).toEqual(["export.zip"]);
    expect(files.size).toBe(0);
    expect(sc.cmds.filter((c) => c === "download_read").length).toBeGreaterThan(0);

    // Listed for the owner with size and sha256.
    const list = (await (await call("GET", `/api/agents/${cy.id}/browser/downloads`)).json()) as { files: Array<{ name: string; size: number; sha256: string }> };
    expect(list.files).toEqual([expect.objectContaining({ name: "export.zip", size: zip.length, sha256: createHash("sha256").update(zip).digest("hex") })]);

    // Audited, both ways.
    const log = JSON.stringify(await (await call("GET", "/api/audit")).json());
    expect(log).toContain("browser.download_saved"); expect(log).toContain("browser.download_refused");

    // The agent is told: saved and untrusted, and refused with the cap named.
    const all = [...msgs, ...((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string }> }).messages].map((m) => m.text);
    expect(all.some((t) => t.includes(`saved a download, file name "export.zip"`) && t.includes("downloads/") && t.includes("untrusted web content"))).toBe(true);
    expect(all.some((t) => t.includes(`download refused, file name "huge.bin"`) && t.includes("over the 1 MB per-file cap; ask the owner to raise it in Settings > Browser"))).toBe(true);

    // A later shell turn reads untrusted bytes: tainted. A platform-only turn isn't.
    expect((await turn("Bash")).reply.tainted).toBe(true);
    expect((await turn("mcp__orcie__remember")).reply.tainted ?? false).toBe(false);

    // The owner's Clear removes the file from storage and lifts the taint.
    expect((await call("POST", `/api/agents/${cy.id}/browser/downloads/clear`, {})).status).toBe(200);
    expect(existsSync(join(storage, "downloads", "export.zip"))).toBe(false);
    expect((await turn("Bash")).reply.tainted ?? false).toBe(false);
  });

  it("#633: a file over the cap from a URL asks the owner; once approved, the same URL's file lands past the cap and the grant is used up", async () => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "orcie-dle2e-"));
    const storage = join(dir, "agent-storage"); mkdirSync(storage);
    const runner: TurnFn = async function* () { /* no turns run here */ };
    svc = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), downloadsDir: join(storage, "downloads") });
    await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
    const agentPort = (svc.address() as AddressInfo).port;
    const files = new Map<string, Buffer>(); const urls = new Map<string, string>();
    const sc = sidecar(files, urls);
    const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
      startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => 8192, egressHold: async () => true,
      token: () => TOKEN, inspect: async () => ({ hostPort: agentPort }), inspectBrowser: async () => ({ state: "running" }), downloadLimitMb: () => 16384,
      browserControl: async (_id: string, c: Record<string, unknown>) => sc.answer(c) } as unknown as AgentContainers;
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
      return ((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string }> }).messages.map((m) => m.text);
    };
    const iso = Buffer.alloc(3 * MB, 5); const src = "https://mirror.example/big.iso";

    // Refused: nothing written, and one owner ask naming the file, its size and the host, bound to "download <url>".
    files.set("big.iso", iso); urls.set("big.iso", src);
    let texts = await turn();
    expect(existsSync(join(storage, "downloads", "big.iso"))).toBe(false); expect(files.size).toBe(0);
    expect(texts.some((t) => t.includes(`download refused, file name "big.iso"`) && t.includes("the owner was asked to allow this one file"))).toBe(true);
    const open = (await (await call("GET", "/api/requests")).json()) as { requests: Array<{ id: number; title: string; kind: string; action?: string }> };
    expect(open.requests).toEqual([expect.objectContaining({ kind: "approval", title: "Allow big.iso (3.0 MB) from mirror.example?", action: `download ${src}`,
      download: { name: "big.iso", bytes: 3 * MB, host: "mirror.example", capMb: 1, limitMb: 16384 } })]); // #633: the facts, for the page's own language
    const rid = open.requests[0]!.id;

    // A second refusal of the same file before the owner answers asks nothing new.
    files.set("big.iso", iso); await turn();
    expect(((await (await call("GET", "/api/requests")).json()) as { requests: unknown[] }).requests).toHaveLength(1);

    // Approved: audited, the agent is told to retry, and the allowance is pushed to the running sidecar.
    expect((await call("POST", `/api/requests/${rid}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();
    texts = ((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string }> }).messages.map((m) => m.text);
    expect(texts.some((t) => t.includes(`request #${rid} lets one download past the per-file cap`))).toBe(true);

    // The retry from the same URL lands, whole, past the 1 MB cap; the grant is used, so the next one is refused again.
    files.set("big.iso", iso); await turn();
    expect(readFileSync(join(storage, "downloads", "big.iso")).equals(iso)).toBe(true);
    const log = JSON.stringify(await (await call("GET", "/api/audit")).json());
    for (const k of ["browser.download_asked", "browser.download_allowed", "browser.download_allowance_used", "browser.download_saved"]) expect(log).toContain(k);
    const all = (await (await call("GET", "/api/requests?state=all")).json()) as { requests: Array<{ id: number; grant?: { used: boolean } }> };
    expect(all.requests.find((r) => r.id === rid)?.grant?.used).toBe(true);
    files.set("big2.iso", iso); urls.set("big2.iso", src); await turn();
    expect(existsSync(join(storage, "downloads", "big2.iso"))).toBe(false);
    // (This rig never starts the sidecar through the registry, so no download_limits push reaches it: the server's own check let the file in.)
  });

  it("#596: a file the sidecar reports as size 10 but is over the cap goes through the server's PUT, is refused part way, and the next file still lands", async () => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "orcie-dle2e-"));
    const storage = join(dir, "agent-storage"); mkdirSync(storage);
    const runner: TurnFn = async function* () { /* no turns run here */ };
    svc = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), downloadsDir: join(storage, "downloads") });
    await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", r));
    const agentPort = (svc.address() as AddressInfo).port;
    const files = new Map<string, Buffer>();
    const sc = sidecar(files, new Map(), new Set(["a-liar.bin"]));
    const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
      startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => 8192, egressHold: async () => true,
      token: () => TOKEN, inspect: async () => ({ hostPort: agentPort }), inspectBrowser: async () => ({ state: "running" }),
      browserControl: async (_id: string, c: Record<string, unknown>) => sc.answer(c) } as unknown as AgentContainers;
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers, browserAvailable: true, serverKeyPath: keyPath() });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cy = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
    // Cap 3 MB, file 5 MB: the first chunk read is under the cap, so the PUT (sent with the reported content-length: 10) has started
    // when a later chunk takes the read past it.
    expect((await call("PUT", "/api/browser/download-cap", { maxMb: 3 })).status).toBe(200);
    const ok = Buffer.from("fine");
    files.set("a-liar.bin", Buffer.alloc(5 * MB, 1)); files.set("b.txt", ok);
    fake.script([{ text: "done", tools: [{ name: "browser_navigate", args: {}, end: "ok" }] }]);
    expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "go", clientMessageId: "m1" })).status).toBe(201);
    await srv.idle(); await srv.idle();

    // Nothing of the liar is written (no partial file either); the honest file lands whole; the sidecar has dropped both.
    expect(readdirSync(join(storage, "downloads"))).toEqual(["b.txt"]);
    expect(readFileSync(join(storage, "downloads", "b.txt")).equals(ok)).toBe(true);
    expect(files.size).toBe(0);
    expect(sc.cmds.filter((c) => c === "download_read").length).toBeGreaterThan(1); // it was read, not refused on its reported size

    const list = (await (await call("GET", `/api/agents/${cy.id}/browser/downloads`)).json()) as { files: Array<{ name: string }> };
    expect(list.files.map((f) => f.name)).toEqual(["b.txt"]);
    const log = JSON.stringify(await (await call("GET", "/api/audit")).json());
    expect(log).toContain("browser.download_refused"); expect(log).toContain("browser.download_saved");
    const texts = ((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string }> }).messages.map((m) => m.text);
    expect(texts.some((t) => t.includes(`download refused, file name "a-liar.bin"`) && t.includes("over the 3 MB per-file cap"))).toBe(true);

    // Nothing is left to retry: a second turn reads nothing more of it.
    const reads = sc.cmds.length;
    fake.script([{ text: "done", tools: [{ name: "browser_navigate", args: {}, end: "ok" }] }]);
    expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "go", clientMessageId: "m2" })).status).toBe(201);
    await srv.idle(); await srv.idle();
    expect(sc.cmds.slice(reads)).not.toContain("download_read");
  });
});
