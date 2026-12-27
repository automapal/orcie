// #176: a failed engine read (a stuck or refusing `docker info`) is not asked again on every GET /api/resources.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";

describe("GET /api/resources when docker info fails", () => {
  let dir: string; let srv: RunningServer;
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
  it("asks the engine once, and answers with the machine's size each time", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-engcache-"));
    const credentials = openFileCredentials(dir, "default");
    const base = createAgentContainers({ runtime: new FakeRuntime(), credentials, image: "orcie-agent:1", dataDir: dir });
    let asked = 0;
    const containers = { ...base, engine: async () => { asked++; return undefined; } };
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers });
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${srv.url}/api/resources`, { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { cpus: number }).cpus).toBeGreaterThan(0);
    }
    expect(asked).toBe(1);
  });
});
