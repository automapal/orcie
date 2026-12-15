// D92 option A: the in-process test cloud (test-cloud.ts) served over HTTP on loopback, so something that speaks HTTP (the shared
// conformance checks, the e2e relay's lookups) can reach it. Test code only: nothing in a running server imports this.
// Author: automapal-backend-dev-2.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createNetServer } from "node:net";
import { createInProcessCloud, type InProcessCloudOptions } from "./test-cloud.js";

export interface HttpTestCloud {
  readonly base: string;
  readonly cloud: ReturnType<typeof createInProcessCloud>;
  close(): Promise<void>;
}
const body = (req: IncomingMessage): Promise<string> => new Promise((ok) => { let b = ""; req.on("data", (d: Buffer) => { b += d.toString("utf8"); if (b.length > 65_536) req.destroy(); }); req.on("end", () => ok(b)); });

export async function startHttpTestCloud(nowS: () => number = () => Math.floor(Date.now() / 1000), opts: Omit<InProcessCloudOptions, "base" | "issuer"> & { /** Sign as this cloud's own origin, as a self-hosted cloud does (default: as the official cloud). */ selfIssuer?: boolean } = {}): Promise<HttpTestCloud> {
  // The approve links carry the cloud's origin, so the port is chosen before the cloud is built.
  const port = await new Promise<number>((ok) => { const t = createNetServer(); t.listen(0, "127.0.0.1", () => { const p = (t.address() as AddressInfo).port; t.close(() => ok(p)); }); });
  const base = `http://127.0.0.1:${port}`;
  const { selfIssuer, ...rest } = opts;
  const cloud = createInProcessCloud(nowS, undefined, { ...rest, base, ...(selfIssuer ? { issuer: base } : {}) });
  const server: Server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const init: RequestInit = { method, headers, ...(method === "GET" || method === "HEAD" ? {} : { body: await body(req) }) };
      const r = await cloud.fetch(`${cloud.base}${req.url ?? "/"}`, init);
      const out: Record<string, string> = {}; r.headers.forEach((v, k) => { out[k] = v; });
      res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
    })().catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  return { base: cloud.base, cloud, close: () => new Promise((ok) => server.close(() => ok())) };
}
