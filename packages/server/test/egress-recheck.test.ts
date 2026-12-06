// QA's follow-up on D69: a hold set while the proxy was resolving a name is checked again before anything goes upstream,
// for plain http:// as for CONNECT. The resolver and the upstream openers are stood in, so nothing leaves the machine.
import { request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { PassThrough } from "node:stream";
import type { AddressInfo, Server } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JS module without types
import { createEgress, egressCommand, holds, told } from "../../browser/src/egress.mjs";

const ME = "127.0.0.1";
let srv: Server | undefined;
afterEach(() => { srv?.close(); srv = undefined; holds.clear(); told.clear(); vi.restoreAllMocks(); });

async function proxy(during: () => void) {
  const request = vi.fn(), connect = vi.fn();
  srv = createEgress({ resolve: async () => { during(); await new Promise((r) => setTimeout(r, 10)); return "93.184.215.14"; }, request, connect });
  await new Promise<void>((r) => srv!.listen(0, ME, r));
  vi.spyOn(console, "log").mockImplementation(() => {});
  return { port: (srv!.address() as AddressInfo).port, request, connect };
}
const plain = (port: number) => new Promise<{ status?: number; body?: string; err?: string }>((done) => {
  const r = httpRequest({ host: ME, port, method: "GET", path: "http://site.example/secret?q=1", headers: { host: "site.example" } }, (res) => {
    let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => done({ status: res.statusCode, body }));
  });
  r.on("error", (e) => done({ err: e.message })); r.end();
});
const tunnel = (port: number) => new Promise<string>((done) => {
  const s = netConnect({ host: ME, port }, () => s.write("CONNECT site.example:443 HTTP/1.1\r\nhost: site.example:443\r\n\r\n"));
  let got = ""; s.on("data", (c) => (got += c)); s.on("close", () => done(got)); s.on("error", () => {});
});
const heldLines = () => (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.why === "held");

describe("egress: the hold is checked again after the name lookup", () => {
  it("plain http: a hold set during the lookup cuts the request and nothing is sent upstream", async () => {
    egressCommand({ cmd: "unhold", addr: ME });
    const p = await proxy(() => egressCommand({ cmd: "hold", addr: ME, hosts: ["login.example"] }));
    const r = await plain(p.port);
    expect(r.status).toBeUndefined(); // the socket was cut by the hold
    // The proxy finishes its lookup after the cut: wait for its line, then check nothing went upstream.
    await vi.waitFor(() => expect(heldLines()).toEqual([expect.objectContaining({ from: ME, host: "site.example", port: 80, allowed: false })]));
    expect(p.request).not.toHaveBeenCalled();
  });

  it("plain http: a hold whose hosts changed during the lookup (socket still open) is refused with a 403", async () => {
    egressCommand({ cmd: "hold", addr: ME, hosts: ["site.example"] });
    const p = await proxy(() => holds.set(ME, ["login.example"]));
    const r = await plain(p.port);
    expect(r.status).toBe(403);
    expect(r.body).toMatch(/password is in use/);
    expect(p.request).not.toHaveBeenCalled();
    expect(heldLines()).toHaveLength(1);
  });

  it("plain http: with no hold the request goes upstream to the resolved address", async () => {
    egressCommand({ cmd: "unhold", addr: ME });
    const p = await proxy(() => {});
    p.request.mockImplementation(() => { const up = new PassThrough(); setImmediate(() => up.emit("error", new Error("stood in"))); return up; });
    const r = await plain(p.port);
    expect(r.status).toBe(502);
    expect(p.request).toHaveBeenCalledWith(expect.objectContaining({ host: "93.184.215.14", port: 80, path: "/secret?q=1" }), expect.any(Function));
  });

  it("CONNECT: a hold whose hosts changed during the lookup is refused and no tunnel is opened", async () => {
    egressCommand({ cmd: "hold", addr: ME, hosts: ["site.example"] });
    const p = await proxy(() => holds.set(ME, ["login.example"]));
    expect(await tunnel(p.port)).toMatch(/^HTTP\/1\.1 403/);
    expect(p.connect).not.toHaveBeenCalled();
    expect(heldLines()).toHaveLength(1);
  });
});
