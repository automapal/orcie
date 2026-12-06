// The real cloud client is built on every install (no test login): before the owner registers it never calls the cloud,
// not even for the key list, at start-up or on the 5-minute refresh; once registered it fetches only from the pinned
// address, and a cloud that can't be reached leaves the server running.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { CLOUD_URL, RELAY_URL } from "../src/adapters/cloud-client.js";
import { cloudWiring, startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openSqliteCloud } from "../src/adapters/sqlite-cloud.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; vi.restoreAllMocks(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("the real cloud client on an install", () => {
  it("makes no outbound call until registered, then fetches keys only from the pinned cloud; the cloud down changes nothing", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-cloudwire-"));
    const realFetch = globalThis.fetch;
    const out: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return realFetch(input, init);
      out.push(url);
      throw new Error("offline");
    }) as typeof fetch);
    const ticks: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 5 * 60_000) ticks.push(fn);
      return realSetInterval(fn, ms, ...rest);
    }) as typeof setInterval);

    srv = await startServer({ port: 0, dataDir: dir });
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) t(); // past 5 minutes
    await new Promise((r) => setTimeout(r, 50));
    expect(out).toEqual([]); // not registered: nothing went out

    const store = openSqliteCloud(dir);
    store.setRegistration({ instanceId: "inst_1", registeredAt: "2026-12-06T00:00:00Z" });
    store.close();
    for (const t of ticks) t();
    await new Promise((r) => setTimeout(r, 50));
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((u) => u === `${CLOUD_URL}/api/v1/keys`)).toBe(true); // only the pinned cloud, only the key list
    expect((await realFetch(`${srv.url}/api/health`)).status).toBe(200); // the cloud down: still running
  });
});

describe("what an install resolves to (D76: options only tests pass must not be missing in production)", () => {
  it("main.ts passes no cloud client and no relay, so an install gets the pinned root, RELAY_URL and its own peer key", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const call = main.slice(main.indexOf("await startServer({"), main.indexOf("});", main.indexOf("await startServer({")));
    expect(call).not.toMatch(/\bcloudSignIn\b/);
    expect(call).not.toMatch(/\brelay\b/);
    expect(call).toMatch(/testLogin: env\["ORCIE_TEST_LOGIN"\] === "1"/);
    expect(cloudWiring({ testLogin: false })).toEqual({ root: "pinned", relay: { url: RELAY_URL }, peerKey: "data_dir" });
    expect(RELAY_URL).toMatch(/^https:\/\/[a-z0-9.-]+\.orcie\.automapal\.com$/);
  });
  it("test login keeps the in-process cloud and no relay unless a test passes one; an injected client is only a constructor option", () => {
    expect(cloudWiring({ testLogin: true })).toEqual({ root: "test", peerKey: "data_dir" });
    expect(cloudWiring({ testLogin: true, relay: { url: "http://127.0.0.1:1" } })).toMatchObject({ root: "test", relay: { url: "http://127.0.0.1:1" } });
  });
});
