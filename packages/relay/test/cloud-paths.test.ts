// The relay's api host passes the instance's POST /api/v1/names/lan-address to the cloud (D144), but still never a visitor's
// GET /api/v1/names/{name}, the relay's own lookup. On the owner's box the POST got the relay's not_found page: no LAN A record, no cert.
// Author: automapal-commander.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TrafficCap } from "../src/cap.js";
import { createRelay, type Relay } from "../src/relay.js";

const DOMAIN = "orcie.automapal.com";
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));

describe("the relay's api host and the names paths", () => {
  let dir: string, cloud: Server, relay: Relay, port: number;
  const reached: string[] = [];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-cloud-paths-"));
    cloud = createServer((q, r) => { reached.push(`${q.method} ${q.url}`); r.setHeader("content-type", "application/json"); r.end('{"ok":true}'); });
    const cloudPort = await listen(cloud);
    relay = createRelay({ tunnelHost: `relay.${DOMAIN}`, domain: DOMAIN, log: () => undefined, api: { host: DOMAIN, port: cloudPort },
      cap: new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined }),
      lookups: { get: async () => ({ kind: "unknown" }), forget: () => undefined, cached: () => false, allowNew: () => true } } as never);
    port = await listen(relay.server);
  });
  afterAll(() => { relay?.close(); cloud?.close(); rmSync(dir, { recursive: true, force: true }); });
  const send = (method: string, path: string) => new Promise<number>((resolve, reject) => {
    const q = request({ host: "127.0.0.1", port, method, path, headers: { host: DOMAIN, "content-type": "application/json" } }, (x) => { x.resume(); x.on("end", () => resolve(x.statusCode ?? 0)); });
    q.on("error", reject); q.end(method === "POST" ? "{}" : undefined);
  });

  it("POST /api/v1/names/lan-address reaches the cloud", async () => {
    expect(await send("POST", "/api/v1/names/lan-address")).toBe(200);
    expect(reached).toContain("POST /api/v1/names/lan-address");
  });
  it("a visitor's GET or HEAD of the lookup path is still refused at the relay", async () => {
    const before = reached.length;
    expect(await send("GET", "/api/v1/names/ann")).toBe(404);
    expect(await send("HEAD", "/api/v1/names/ann")).toBe(404);
    expect(await send("GET", "/api/v1/names/lan-address")).toBe(404);
    expect(reached.length).toBe(before);
  });
});
