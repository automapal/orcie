// Windows audit B3: POST /api/local/stop stops the server for `orcie down`, only with the service token on a local request.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-stop-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

describe("B3 POST /api/local/stop", () => {
  it("with the service token: 202, then the stop callback runs", async () => {
    let stops = 0;
    srv = await startServer({ port: 0, dataDir: dir, onStopRequest: () => { stops++; } });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const r = await fetch(`${srv.url}/api/local/stop`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(r.status).toBe(202);
    await new Promise((d) => setTimeout(d, 20));
    expect(stops).toBe(1);
  });
  it("no token, a wrong one, or the owner's own session without the token: 401 and nothing stops", async () => {
    let stops = 0;
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, onStopRequest: () => { stops++; } });
    const owner = await ownerSession(srv.url, dir, true);
    for (const h of [{}, { authorization: "Bearer nope" }, { cookie: owner.cookie, "x-csrf-token": owner.csrf }] as Array<Record<string, string>>) {
      const r = await fetch(`${srv.url}/api/local/stop`, { method: "POST", headers: h });
      expect(r.status).toBe(401);
    }
    await new Promise((d) => setTimeout(d, 20));
    expect(stops).toBe(0);
  });
  it("a server with no stop callback refuses it", async () => {
    srv = await startServer({ port: 0, dataDir: dir });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    expect((await fetch(`${srv.url}/api/local/stop`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });
});
