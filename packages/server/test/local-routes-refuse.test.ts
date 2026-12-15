// Being on the local address is not being the owner (QA, after agents were found able to reach the host's localhost):
// without a session cookie or the service token, every route that is not public answers 401, and the three
// `access: "local"` routes check the service token themselves.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";

let dir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-lr-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

/** The only credential-free local route that answers: the running version. */
const OPEN = new Set(["GET /api/status"]);

describe("the local address alone grants nothing", () => {
  it("every route that is not health or public refuses a request with no cookie and no service token (401), whatever Host and Origin it sends", async () => {
    srv = await startServer({ port: 0, dataDir: dir });
    const local = new URL(srv.url).host;
    const open: string[] = [], wrong: string[] = [];
    let checked = 0;
    for (const r of M1_ROUTES) {
      if (r.access === "health" || r.access === "public") continue;
      const key = `${r.method} ${r.pattern}`;
      const path = r.pattern.replace(/:[A-Za-z]+/g, "x1");
      for (const headers of [{ host: local }, { host: "127.0.0.1:8088" }, { host: local, origin: `http://${local}` }] as Array<Record<string, string>>) {
        const body: string | undefined = r.method === "GET" ? undefined : "{}";
        const res = await fetch(`${srv.url}${path}`, { method: r.method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body } : {}), redirect: "manual" });
        await res.arrayBuffer();
        checked++;
        if (OPEN.has(key)) { if (res.status !== 200) wrong.push(`${key} ${res.status}`); continue; }
        if (res.status !== 401) (res.status < 300 ? open : wrong).push(`${key} -> ${res.status}`);
      }
    }
    expect(open).toEqual([]);
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });

  it("the service-token routes refuse a missing, wrong or cookie-only caller", async () => {
    srv = await startServer({ port: 0, dataDir: dir });
    for (const [method, path] of [["POST", "/api/2fa/reset"], ["POST", "/api/2fa/setup-code"], ["POST", "/api/local-signin/new"], ["POST", "/api/local/stop"]] as const) {
      for (const h of [{}, { authorization: "Bearer not-the-token" }, { cookie: "sid=nothing" }] as Array<Record<string, string>>) {
        const r = await fetch(`${srv.url}${path}`, { method, headers: { ...h, "content-type": "application/json" }, body: "{}" });
        expect([path, r.status]).toEqual([path, 401]);
      }
    }
  });
});
