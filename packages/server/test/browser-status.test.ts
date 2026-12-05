// D58(d) follow-up (QA on 3c8f9ac): the page reads why an agent's browser is off. GET /api/agents and the `agent` event carry
// browserStatus: off, stopped, running, wrong_profile, start_failed (no_capacity comes with D62's on-demand start).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import type { AgentContainers } from "../src/domain/agent-containers.js";
import type { BrowserOff } from "../src/ports.js";
import { keyPath, ownerSession } from "./browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot(available = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-bst-"));
  let off: ((agentId: string, o: BrowserOff | undefined) => void) | undefined;
  let running = false;
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    useBrowserOff: (fn: typeof off) => { off = fn; },
    browserControl: async (_id: string, c: Record<string, unknown>) => (c["cmd"] === "state" ? { running, control: { holder: "agent", since: 1, pending: false }, active: false, session: 1 } : { ok: true }),
  } as unknown as AgentContainers;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: available, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const status = async (name = "Cy") => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string; browserStatus?: string }> }).agents.find((a) => a.name === name)?.browserStatus;
  return { call, status, off: (id: string, o: BrowserOff | undefined) => off!(id, o), setRunning: (r: boolean) => { running = r; } };
}

describe("browserStatus on the agent the page reads (D58(d))", () => {
  it("is wrong_profile or start_failed while the browser is kept off, stopped after a clean start, off when switched off", async () => {
    const w = await boot();
    await w.call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
    expect(await w.status()).toBe("stopped");
    w.off("cy", { code: "wrong_profile", removal: "removed" });
    expect(await w.status()).toBe("wrong_profile");
    w.off("cy", { code: "browser_start_failed", removal: "killed" });
    expect(await w.status()).toBe("start_failed");
    w.off("cy", undefined); // a clean start
    expect(await w.status()).toBe("stopped");
    expect((await w.call("PATCH", "/api/agents/cy", { browser: false })).status).toBe(200);
    expect(await w.status()).toBe("off");
  });
  it("is running when the sidecar reports running", async () => {
    const w = await boot();
    await w.call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
    w.setRunning(true);
    expect((await w.call("GET", "/api/agents/cy/browser")).status).toBe(200); // reads the sidecar's state
    expect(await w.status()).toBe("running");
  });
  it("is off for every agent while the build holds the browser back", async () => {
    const w = await boot(false);
    await w.call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true });
    expect(await w.status()).toBe("off");
  });
});
