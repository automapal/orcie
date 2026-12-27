// D58(d) follow-up (QA on 3c8f9ac): the page reads why an agent's browser is off. GET /api/agents and the `agent` event carry
// browserStatus: off, stopped, running, wrong_profile, start_failed (no_capacity comes with D62's on-demand start).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot(available = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-bst-"));
  // D62: the sidecar starts per turn; `mode` is how its next start goes.
  let mode: "ok" | "wrong" | "failed" = "ok";
  const up = new Set<string>(); const starts: string[] = [];
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    useBrowserOff: () => undefined, freeMemoryMb: async () => undefined,
    startBrowser: async (id: string) => {
      starts.push(id);
      if (mode === "wrong") throw Object.assign(new Error("wrong_profile"), { code: "wrong_profile", removal: "removed" });
      if (mode === "failed") throw Object.assign(new Error("browser_start_failed"), { code: "browser_start_failed", removal: "removed" });
      up.add(id);
    },
    removeBrowser: async (id: string) => { up.delete(id); },
    browserControl: async (id: string, c: Record<string, unknown>) => (!up.has(id) ? undefined : c["cmd"] === "state" ? { running: true, control: { holder: "agent", since: 1, pending: false }, active: false, session: 1 } : { ok: true }),
    egressHold: async () => true,
  } as unknown as AgentContainers;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: available, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const status = async (name = "Cy") => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string; browserStatus?: string }> }).agents.find((a) => a.name === name)?.browserStatus;
  let n = 0;
  const turn = async () => { await call("POST", "/api/conversations/dm-cy/messages", { text: "hi", clientMessageId: `m${++n}` }); await srv!.idle(); };
  const again = async () => { await call("PATCH", "/api/agents/cy", { browser: false }); await call("PATCH", "/api/agents/cy", { browser: true }); await srv!.idle(); };
  return { call, status, turn, again, starts, setMode: (m: typeof mode) => { mode = m; } };
}

describe("browserStatus on the agent the page reads (D58(d), D62)", () => {
  it("is stopped before any turn, running once a turn started it, start_failed or wrong_profile after a refused start, off when switched off", async () => {
    const w = await boot();
    await w.call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
    expect(await w.status()).toBe("stopped");
    await w.turn();
    expect(await w.status()).toBe("running");
    await w.again(); // switched off and on: the sidecar goes, and its marks with it
    expect(await w.status()).toBe("stopped");
    w.setMode("failed"); await w.turn();
    expect(await w.status()).toBe("start_failed");
    await w.again();
    w.setMode("wrong"); await w.turn();
    expect(await w.status()).toBe("wrong_profile");
    const n = w.starts.length;
    await w.turn();
    expect(w.starts.length, "wrong_profile isn't retried on every turn").toBe(n);
    expect((await w.call("PATCH", "/api/agents/cy", { browser: false })).status).toBe(200);
    expect(await w.status()).toBe("off");
  });
  it("is off for every agent while the build holds the browser back", async () => {
    const w = await boot(false);
    await w.call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true });
    expect(await w.status()).toBe("off");
  });
});
