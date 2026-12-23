import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { KEEP_ALIVE_MS } from "../../src/adapters/http/keep-alive.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

// The pause-ui ECONNRESET (lead, 2026-12-05): an idle kept-alive connection must outlive the 5 s Node default, so a client that
// reuses it after a pause is not reset; and headersTimeout stays above keepAliveTimeout.
it("keeps an idle connection open past Node's 5 s default and advertises the longer timeout", async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-ka-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = () => new Promise<{ port: number; ka: string }>((ok, bad) => {
    http.get(`${srv!.url}/api/health`, { agent }, (res) => { const port = res.socket.localPort ?? 0; res.resume(); res.on("end", () => ok({ port, ka: String(res.headers["keep-alive"] ?? "") })); }).on("error", bad);
  });
  const a = await get();
  expect(a.ka).toBe(`timeout=${KEEP_ALIVE_MS / 1000}`);
  await new Promise((r) => setTimeout(r, 5_600));
  const b = await get(); // same socket, no reset
  expect(b.port).toBe(a.port);
  agent.destroy();
}, 15_000);
