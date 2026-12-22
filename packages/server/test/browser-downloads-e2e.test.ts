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
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import type { AgentContainers } from "../src/domain/agent-containers.js";
import { createAgentService } from "../../agent/src/service.js";
import { toolAllowed, withDecide, type TurnFn } from "../../agent/src/claude.js";
import { keyPath, ownerSession } from "./browser-auth.js";

const TOKEN = "t".repeat(32);
const MB = 1024 * 1024;
let dir = ""; let srv: RunningServer | undefined; let svc: Server | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; svc?.close(); svc = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** A sidecar holding saved files, answering the hand-off commands the way packages/browser/src/main.mjs does. */
function sidecar(files: Map<string, Buffer>) {
  const cmds: string[] = [];
  const answer = async (c: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
    cmds.push(String(c["cmd"]));
    const name = String(c["name"]);
    switch (c["cmd"]) {
      case "downloads": return { files: [...files].map(([n, b]) => ({ name: n, size: b.length })), refused: [] };
      case "download_read": {
        const b = files.get(name); if (!b) return { error: "unknown file" };
        const off = Number(c["offset"]), len = Number(c["len"]);
        return { data: b.subarray(off, off + len).toString("base64"), done: off + len >= b.length };
      }
      case "download_drop": files.delete(name); return { ok: true };
    }
    return undefined;
  };
  return { cmds, answer };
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
});
