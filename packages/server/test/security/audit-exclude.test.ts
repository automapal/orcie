// #1007: GET /api/audit takes `exclude` (a kind or a prefix ending in ".") so the Changes list can leave out model calls;
// a malformed value is a 400, like a malformed `kind`.
// Author: automapal-orcie-be-2
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let keyDir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

describe("#1007 GET /api/audit exclude", () => {
  it("rejects a malformed exclude and accepts a dotted prefix or an exact kind", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1007-route-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-key-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
    const owner = await ownerSession(srv.url, dir, false);
    const get = (q: string) => fetch(`${srv!.url}/api/audit${q}`, { headers: { cookie: owner.cookie } });
    for (const bad of ["Model.", "model..call", "model call", "a;drop"]) {
      const r = await get(`?exclude=${encodeURIComponent(bad)}`);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe("exclude is not a valid kind");
    }
    for (const ok of ["model.", "model.call"]) {
      const r = await get(`?exclude=${ok}`);
      expect(r.status).toBe(200);
      const entries = ((await r.json()) as { entries: Array<{ kind: string }> }).entries;
      expect(entries.every((e) => !e.kind.startsWith("model."))).toBe(true);
    }
  });
});
