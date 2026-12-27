// Refusals answered before the body is read leave the connection usable for the next request (Node 26 keep-alive). One socket per step; the body is framed with Content-Length.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Agent, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const HOST = "app.example.com";
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-ka-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-kakey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

function call(agent: Agent, base: string, method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((ok, bad) => {
    const r = request({ host: u.hostname, port: Number(u.port), method, path, setHost: false, agent }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("error", bad);
    for (const [k, v] of headers) r.appendHeader(k, v);
    // A body needs framing: Node does not add Content-Length to a DELETE, and the unframed bytes then corrupt the next request on a reused socket (Node 26).
    if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
  });
}
const BODY = JSON.stringify({ pad: "x".repeat(64 * 1024) });

describe("early refusals drain the body, so the next request on the same connection works", () => {
  it("every refusal step on one keep-alive socket, each followed by a health check", async () => {
    srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0 });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const link = await (await fetch(`${srv.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).json() as { link: string };
    const r = await fetch(link.link, { redirect: "manual" });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const local = srv.url, pubUrl = srv.publicListenUrl!;
    const lhost: Array<[string, string]> = [["Host", new URL(local).host], ["content-type", "application/json"]];
    const phost: Array<[string, string]> = [["Host", HOST], ["CF-Connecting-IP", "192.0.2.10"], ["content-type", "application/json"]];
    const steps: Array<[string, string, string, string, Array<[string, string]>, number]> = [
      ["bad origin", local, "POST", "/api/agents", [...lhost, ["Origin", "http://evil.example"], ["Cookie", cookie]], 403],
      ["missing csrf", local, "POST", "/api/agents", [...lhost, ["Cookie", cookie]], 403],
      ["401", local, "POST", "/api/agents", lhost, 401],
      ["bad id", local, "DELETE", "/api/agents/!!bad!!", [...lhost, ["Cookie", cookie]], 404],
      ["public bad host", pubUrl, "POST", "/api/agents", [["Host", "other.example.com"], ["content-type", "application/json"]], 421],
      ["public no origin", pubUrl, "POST", "/api/agents", phost, 403],
      ["public deny list 404", pubUrl, "POST", "/api/fleet/recreate", [...phost, ["Origin", `https://${HOST}`]], 404],
    ];
    for (const [name, base, method, path, headers, want] of steps) {
      const agent = new Agent({ keepAlive: true, maxSockets: 1 });
      try {
        const a = await call(agent, base, method, path, headers, BODY);
        expect(a.status, name).toBe(want);
        // The same agent (one socket, reused) must now get a normal answer.
        const h = await call(agent, base, "GET", "/api/health", base === local ? [["Host", new URL(local).host]] : [["Host", HOST], ["CF-Connecting-IP", "192.0.2.10"]]);
        expect(h.status, `${name}: health after`).toBe(200);
      } finally { agent.destroy(); }
    }
  });
});
