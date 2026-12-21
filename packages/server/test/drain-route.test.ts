// #453: POST/GET /api/local/drain: loopback plus the service token, like stop. Drain stops new turns; ending it resumes.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";

let dir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-drain-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

describe("#453 /api/local/drain", () => {
  it("refuses without the service token", async () => {
    srv = await startServer({ port: 0, dataDir: dir });
    for (const h of [{}, { authorization: "Bearer nope" }] as Array<Record<string, string>>) {
      expect((await fetch(`${srv.url}/api/local/drain`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify({ on: true }) })).status).toBe(401);
      expect((await fetch(`${srv.url}/api/local/drain`, { headers: h })).status).toBe(401);
    }
  });
  it("on:true starts the drain, GET shows it, on:false ends it; a bad body is 400", async () => {
    srv = await startServer({ port: 0, dataDir: dir });
    const h = { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, "content-type": "application/json" };
    const post = (b: unknown) => fetch(`${srv!.url}/api/local/drain`, { method: "POST", headers: h, body: JSON.stringify(b) });
    const on = await post({ on: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ draining: true, running: [] });
    expect(await (await fetch(`${srv.url}/api/local/drain`, { headers: h })).json()).toEqual({ draining: true, running: [] });
    expect((await post({ on: "yes" })).status).toBe(400);
    expect((await post({ on: true, cut: -1 })).status).toBe(400);
    expect((await post({ on: true, ttlMs: 0 })).status).toBe(400);
    expect(await (await post({ on: false })).json()).toEqual({ draining: false, running: [] });
  });
  it("a drain nobody ends expires by itself (ttlMs) and the server answers again", async () => {
    srv = await startServer({ port: 0, dataDir: dir });
    const h = { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, "content-type": "application/json" };
    const get = async () => (await (await fetch(`${srv!.url}/api/local/drain`, { headers: h })).json() as { draining: boolean }).draining;
    expect((await fetch(`${srv.url}/api/local/drain`, { method: "POST", headers: h, body: JSON.stringify({ on: true, ttlMs: 300 }) })).status).toBe(200);
    expect(await get()).toBe(true);
    await new Promise((r) => setTimeout(r, 700));
    expect(await get()).toBe(false);
  });
});
