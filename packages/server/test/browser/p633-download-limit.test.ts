// [automapal-orcie-frontend] #633 part 2: the most the per-file download cap can be. With the disk limit on, it is the browser disk
// (agent-containers: browserGb * 1024); with it off, the data volume's free space (server.ts downloadLimitMb, statfs).
import { mkdtempSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** 3 GB, so the bound (3072) is not the server's 2048 fallback and not a free-space reading. */
const BROWSER_GB = 3;

async function boot(disks: boolean) {
  dir = mkdtempSync(join(tmpdir(), "orcie-dllimit-"));
  const credentials = openFileCredentials(dir, "default");
  const containers = createAgentContainers({ runtime: new FakeRuntime(), credentials, image: "orcie-agent:1", dataDir: dir,
    ...(disks ? { disks: { dataGb: 20, browserGb: BROWSER_GB } } : {}) });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = async (method: string, body?: unknown) => {
    const r = await fetch(`${srv!.url}/api/browser/download-cap`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json()) as { maxMb?: number; limitMb?: number; code?: string } };
  };
  return { containers, call };
}

describe("#633 the download cap's bound", () => {
  it("agent-containers: the browser disk in MB when the disk limit is on, none when it is off", async () => {
    expect((await boot(true)).containers.downloadLimitMb?.()).toBe(BROWSER_GB * 1024);
    await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    expect((await boot(false)).containers.downloadLimitMb?.()).toBeUndefined();
  });

  it("disk limit on: the route's bound is the browser disk; one MB over is bad_cap", async () => {
    const { call } = await boot(true);
    expect((await call("GET")).body).toEqual({ maxMb: 100, limitMb: 3072 });
    expect(await call("PUT", { maxMb: 3072 })).toEqual({ status: 200, body: { maxMb: 3072, limitMb: 3072 } });
    expect(await call("PUT", { maxMb: 3073 })).toMatchObject({ status: 400, body: { code: "bad_cap", limitMb: 3072 } });
  });

  it("disk limit off: the bound is the data volume's free space, not a fixed number", async () => {
    const { call } = await boot(false);
    const f = statfsSync(dir);
    const free = Math.floor((Number(f.bavail) * Number(f.bsize)) / (1024 * 1024));
    const { limitMb } = (await call("GET")).body;
    // Other writes on the volume move it a little between the two readings.
    expect(Math.abs(limitMb! - free)).toBeLessThanOrEqual(256);
    expect(await call("PUT", { maxMb: limitMb! + 1024 })).toMatchObject({ status: 400, body: { code: "bad_cap" } });
  });
});
