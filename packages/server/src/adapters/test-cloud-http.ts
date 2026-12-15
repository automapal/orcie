// D92 option A: the in-process test cloud (test-cloud.ts) served over HTTP on loopback, so something that speaks HTTP (the shared
// conformance checks, the e2e relay's lookups) can reach it. Test code only: nothing in a running server imports this.
// Author: automapal-backend-dev-2.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createInProcessCloud } from "./test-cloud.js";

export interface HttpTestCloud {
  readonly base: string;
  readonly cloud: ReturnType<typeof createInProcessCloud>;
  close(): Promise<void>;
}
const body = (req: IncomingMessage): Promise<string> => new Promise((ok) => { let b = ""; req.on("data", (d: Buffer) => { b += d.toString("utf8"); if (b.length > 65_536) req.destroy(); }); req.on("end", () => ok(b)); });

export async function startHttpTestCloud(nowS: () => number = () => Math.floor(Date.now() / 1000)): Promise<HttpTestCloud> {
  const cloud = createInProcessCloud(nowS);
  const server: Server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const init: RequestInit = { method, ...(method === "GET" || method === "HEAD" ? {} : { body: await body(req) }) };
      const r = await cloud.fetch(`${cloud.base}${req.url ?? "/"}`, init);
      const headers: Record<string, string> = {}; r.headers.forEach((v, k) => { headers[k] = v; });
      res.writeHead(r.status, headers).end(Buffer.from(await r.arrayBuffer()));
    })().catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, cloud, close: () => new Promise((ok) => server.close(() => ok())) };
}
