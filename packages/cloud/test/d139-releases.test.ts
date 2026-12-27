// D139(b): the release mirror at /releases/* (releases.ts). Author: automapal-backend-dev.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { createReleases, parseRange, RELEASE_BYTES_PER_ADDR_HOUR, releasePath } from "../src/releases.js";
import { createCloudServer } from "../src/server.js";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync } from "node:fs";
import { makeCloud, rawX, writeSecret } from "./helpers.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0)) f(); });

function folder() {
  const root = mkdtempSync(join(tmpdir(), "orcie-rel-"));
  const dir = join(root, "releases"), outside = join(root, "outside");
  mkdirSync(join(dir, "0.1.108"), { recursive: true }); mkdirSync(join(dir, "node", "v26.14.0"), { recursive: true }); mkdirSync(outside);
  writeFileSync(join(dir, "LATEST"), "0.1.108\n");
  writeFileSync(join(dir, "install.sh"), "#!/bin/sh\n");
  const tar = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  writeFileSync(join(dir, "0.1.108", "orcie-0.1.108.tar.gz"), tar);
  writeFileSync(join(dir, "0.1.108", "orcie-0.1.108.tar.gz.sha256"), "ab".repeat(32) + "  orcie-0.1.108.tar.gz\n");
  writeFileSync(join(dir, "0.1.108", "SHA256SUMS"), "sums\n");
  writeFileSync(join(dir, "0.1.108", "SHA256SUMS.sig"), Buffer.alloc(64, 7));
  writeFileSync(join(dir, "0.1.108", "notes.txt"), "not in the layout\n");
  writeFileSync(join(dir, "node", "v26.14.0", "SHASUMS256.txt"), "node sums\n");
  writeFileSync(join(dir, "node", "v26.14.0", "node-v26.14.0-linux-arm64.tar.gz"), "node");
  writeFileSync(join(outside, "SHA256SUMS"), "secret\n");
  symlinkSync(outside, join(dir, "9.9.9")); // a symlinked version folder pointing out
  mkdirSync(join(dir, "0.1.107", "SHA256SUMS"), { recursive: true }); // a folder where a file is expected
  symlinkSync(join(outside, "SHA256SUMS"), join(dir, "0.1.108", "SHA256SUMS.sig2"));
  closers.push(() => rmSync(root, { recursive: true, force: true }));
  return { dir, tar };
}

let served = 0;
async function serve(dir: string, o: { perAddr?: number; total?: number; nowMs?: () => number } = {}) {
  const r = createReleases({ dir, onBytes: (n) => { served += n; }, ...o });
  // The test client names its address in a header; the cloud passes clientAddress(req).
  const s = createServer((req, res) => { void r.handle(req, res, new URL(req.url ?? "/", "http://x").pathname, req.method ?? "GET", String(req.headers["x-addr"] ?? "a")).then((done) => { if (!done) { res.writeHead(418); res.end(); } }); });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  closers.push(() => s.close());
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** The smallest valid cloud config, as config.test.ts builds it. */
function minimal(): NodeJS.ProcessEnv {
  const d = mkdtempSync(join(tmpdir(), "orcie-relcfg-"));
  chmodSync(d, 0o700);
  closers.push(() => rmSync(d, { recursive: true, force: true }));
  return { ORCIE_CLOUD_DATA_DIR: d, ORCIE_CLOUD_WRAPPING_KEY: writeSecret(d, "wrap.pem", "x"), ORCIE_CLOUD_ROOT_PUBLIC: rawX(generateKeyPairSync("ed25519").publicKey), ORCIE_CLOUD_GOOGLE_CLIENT_ID: "id", ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE: writeSecret(d, "g.txt", "s") };
}

describe("D139(b): the release mirror", () => {
  it("serves exactly the layout's names, with type, length and caching; anything else is a bare 404 with no listing", async () => {
    const { dir, tar } = folder();
    const base = await serve(dir);
    const t = await fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`);
    expect(t.status).toBe(200);
    expect(Buffer.from(await t.arrayBuffer())).toEqual(tar);
    expect(Object.fromEntries(["content-type", "content-length", "accept-ranges", "cache-control", "x-content-type-options"].map((h) => [h, t.headers.get(h)]))).toEqual({
      "content-type": "application/gzip", "content-length": "1000", "accept-ranges": "bytes", "cache-control": "public, max-age=86400, immutable", "x-content-type-options": "nosniff",
    });
    const latest = await fetch(`${base}/releases/LATEST`);
    expect([latest.status, await latest.text(), latest.headers.get("cache-control")]).toEqual([200, "0.1.108\n", "public, max-age=60"]);
    const inst = await fetch(`${base}/releases/install.sh`);
    expect([inst.status, inst.headers.get("content-type"), inst.headers.get("cache-control")]).toEqual([200, "text/x-shellscript; charset=utf-8", "public, max-age=60"]);
    for (const p of ["/releases/0.1.108/SHA256SUMS", "/releases/0.1.108/SHA256SUMS.sig", "/releases/0.1.108/orcie-0.1.108.tar.gz.sha256", "/releases/node/v26.14.0/SHASUMS256.txt", "/releases/node/v26.14.0/node-v26.14.0-linux-arm64.tar.gz"]) {
      expect((await fetch(base + p)).status, p).toBe(200);
    }
    expect((await fetch(`${base}/releases/0.1.108/SHA256SUMS.sig`)).headers.get("content-type")).toBe("application/octet-stream");
    for (const p of ["/releases", "/releases/", "/releases/0.1.108", "/releases/0.1.108/", "/releases/node/", "/releases/0.1.108/notes.txt", "/releases/0.1.108/orcie-0.1.107.tar.gz",
      "/releases/0.1.108/orcie-0.1.108.tar.gz/", "/releases/01.1.108/SHA256SUMS", "/releases/0.1.109/SHA256SUMS",
      "/releases/node/v26.14.0/node-v26.14.1-linux-arm64.tar.gz", "/releases/node/v26.14.0/node-v26.14.0-win-x64.zip", "/releases/node/26.14.0/SHASUMS256.txt",
      "/releases/9.9.9/SHA256SUMS", "/releases/0.1.108/SHA256SUMS.sig2", "/releases/LATEST/", "/releases/0.1.107/SHA256SUMS"]) {
      const r = await fetch(base + p);
      expect([p, r.status, await r.text()]).toEqual([p, 404, "not found\n"]);
    }
  });

  it("a path that climbs out, sent as written (fetch would tidy it first), never reaches a file outside the folder", async () => {
    const { dir } = folder();
    const base = new URL(await serve(dir));
    const raw = (path: string) => new Promise<{ status: number; body: string }>((ok, fail) => {
      request({ host: base.hostname, port: base.port, path, method: "GET" }, (r) => { let b = ""; r.on("data", (d: Buffer) => { b += d.toString(); }); r.on("end", () => ok({ status: r.statusCode ?? 0, body: b })); }).on("error", fail).end();
    });
    // The outside folder holds a file named SHA256SUMS ("secret"); a symlinked version folder (9.9.9) points at it.
    for (const p of ["/releases/9.9.9/SHA256SUMS", "/releases/0.1.108/../9.9.9/SHA256SUMS", "/releases/../outside/SHA256SUMS", "/releases/0.1.108/../../outside/SHA256SUMS",
      "/releases/%2e%2e/outside/SHA256SUMS", "/releases/0.1.108/%2e%2e/%2e%2e/outside/SHA256SUMS", "/releases/0.1.108/SHA256SUMS.sig2", "/releases/0.1.108%2f..%2f..%2foutside/SHA256SUMS"]) {
      const r = await raw(p);
      expect([p, r.body]).not.toEqual([p, "secret\n"]);
      expect([p, r.status]).not.toEqual([p, 200]);
    }
    // Dot segments are resolved before the name is matched, so this is just /releases/LATEST.
    expect(await raw("/releases/0.1.108/../LATEST")).toEqual({ status: 200, body: "0.1.108\n" });
  });

  it("is read-only: only GET and HEAD; HEAD gives the length with no body", async () => {
    const { dir } = folder();
    const base = await serve(dir);
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const r = await fetch(`${base}/releases/LATEST`, { method, body: method === "DELETE" ? undefined : "x" });
      expect([method, r.status, r.headers.get("allow")]).toEqual([method, 405, "GET, HEAD"]);
    }
    const before = served;
    const h = await fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`, { method: "HEAD" });
    expect([h.status, h.headers.get("content-length"), (await h.arrayBuffer()).byteLength]).toEqual([200, "1000", 0]);
    expect(served).toBe(before); // HEAD reads nothing (and counts no bytes out)
    await (await fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`, { headers: { range: "bytes=0-9" } })).arrayBuffer();
    expect(served).toBe(before + 10);
  });

  it("ranges: one range gives 206 with Content-Range; past the end is 416; several ranges give the whole file", async () => {
    const { dir, tar } = folder();
    const base = await serve(dir);
    const get = (range: string) => fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`, { headers: { range } });
    for (const [range, start, end] of [["bytes=0-99", 0, 99], ["bytes=900-", 900, 999], ["bytes=-10", 990, 999], ["bytes=990-5000", 990, 999]] as const) {
      const r = await get(range);
      expect([range, r.status, r.headers.get("content-range"), r.headers.get("content-length")]).toEqual([range, 206, `bytes ${start}-${end}/1000`, String(end - start + 1)]);
      expect(Buffer.from(await r.arrayBuffer())).toEqual(tar.subarray(start, end + 1));
    }
    for (const range of ["bytes=1000-", "bytes=5-4", "bytes=-0"]) {
      const r = await get(range);
      expect([range, r.status, r.headers.get("content-range")]).toEqual([range, 416, "bytes */1000"]);
    }
    const all = await get("bytes=0-1,5-9");
    expect([all.status, (await all.arrayBuffer()).byteLength]).toEqual([200, 1000]);
    expect(parseRange("items=0-1", 10)).toBeUndefined();
    expect(parseRange("bytes=-", 10)).toBeUndefined();
  });

  it("a download budget per address and for the whole mirror, per hour (QA-2 on 23204e73): past it 429 with Retry-After", async () => {
    const { dir } = folder();
    let now = 1_000_000;
    const base = await serve(dir, { perAddr: 2500, total: 4500, nowMs: () => now });
    // Each body is read in full, as a real download would.
    const tar = async (addr: string, headers: Record<string, string> = {}) => { const r = await fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`, { headers: { "x-addr": addr, ...headers } }); const body = Buffer.from(await r.arrayBuffer()); return { status: r.status, headers: r.headers, text: async () => body.toString() }; };
    expect((await tar("one")).status).toBe(200);
    expect((await tar("one")).status).toBe(200); // 2000 of 2500
    expect((await fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`, { method: "HEAD", headers: { "x-addr": "one" } })).status).toBe(200); // HEAD spends nothing
    expect((await tar("one", { range: "bytes=0-499" })).status).toBe(206); // a range spends its own length: 2500
    const over = await tar("one");
    expect([over.status, over.headers.get("retry-after"), await over.text()]).toEqual([429, "3600", "download budget spent\n"]);
    expect((await tar("one", { range: "bytes=0-0" })).status).toBe(429);
    // Another address has its own budget, until the mirror's total (4500) runs out: 2500 + 1000 + 1000 = 4500.
    expect((await tar("two")).status).toBe(200);
    expect((await tar("two")).status).toBe(200);
    const all = await tar("three");
    expect([all.status, all.headers.get("retry-after")]).toEqual([429, "3600"]);
    // The hour ends: both budgets start again.
    now += 3_600_000;
    expect((await tar("one")).status).toBe(200);
    expect((await tar("three")).status).toBe(200);
  });

  it("the cloud counts the budget per client address", async () => {
    const { dir } = folder();
    const c = makeCloud();
    const { server } = createCloudServer({ store: c.store, releasesDir: dir });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    closers.push(() => { server.close(); c.store.close(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // 500 MB a hour per address by default: the 1000-byte tarball goes through, and the count is per address (orcie-client-ip
    // from loopback, as the relay sends it).
    for (const ip of ["198.51.100.1", "198.51.100.2"]) expect((await fetch(`${base}/releases/0.1.108/orcie-0.1.108.tar.gz`, { headers: { "orcie-client-ip": ip } })).status).toBe(200);
    expect(RELEASE_BYTES_PER_ADDR_HOUR).toBe(500 * 1024 * 1024);
  });

  it("the layout names: a version inside a file name must be its folder's", () => {
    expect(releasePath("/releases/LATEST")).toEqual(["LATEST"]);
    expect(releasePath("/releases/1.2.3/orcie-1.2.3.tar.gz")).toEqual(["1.2.3", "orcie-1.2.3.tar.gz"]);
    expect(releasePath("/releases/1.2.3/orcie-1.2.4.tar.gz")).toBeUndefined();
    expect(releasePath("/releases/node/v1.2.3/node-v1.2.3-darwin-x64.tar.gz")).toEqual(["node", "v1.2.3", "node-v1.2.3-darwin-x64.tar.gz"]);
    expect(releasePath("/releases/node/v1.2.3/node-v1.2.4-darwin-x64.tar.gz")).toBeUndefined();
  });

  // #643 step 1 [automapal-orcie-be-4]: the single binaries and their .sha256, for the four platforms install.sh knows.
  it("#643: serves the single binaries (bytes, immutable) and their .sha256, and nothing like them", async () => {
    for (const p of ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]) {
      expect(releasePath(`/releases/1.2.3/orcie-1.2.3-${p}`)).toEqual(["1.2.3", `orcie-1.2.3-${p}`]);
      expect(releasePath(`/releases/1.2.3/orcie-1.2.3-${p}.sha256`)).toEqual(["1.2.3", `orcie-1.2.3-${p}.sha256`]);
    }
    for (const p of ["/releases/1.2.3/orcie-1.2.4-linux-x64", "/releases/1.2.3/orcie-1.2.3-win-x64", "/releases/1.2.3/orcie-1.2.3-linux-x86",
      "/releases/1.2.3/orcie-1.2.3-linux-x64.exe", "/releases/1.2.3/orcie-1.2.3-linux-x64.tar.gz", "/releases/1.2.3/orcie-1.2.3-linux-x64.sha256.sig",
      "/releases/1.2.3/orcie-1.2.3", "/releases/1.2.3/orcie-1.2.3-linux", "/releases/node/v1.2.3/orcie-1.2.3-linux-x64"]) expect(releasePath(p), p).toBeUndefined();
    const { dir } = folder();
    const bin = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7) % 256));
    writeFileSync(join(dir, "0.1.108", "orcie-0.1.108-linux-arm64"), bin);
    writeFileSync(join(dir, "0.1.108", "orcie-0.1.108-linux-arm64.sha256"), "cd".repeat(32) + "  orcie-0.1.108-linux-arm64\n");
    const base = await serve(dir);
    const b = await fetch(`${base}/releases/0.1.108/orcie-0.1.108-linux-arm64`);
    expect([b.status, b.headers.get("content-type"), b.headers.get("content-length"), b.headers.get("cache-control")]).toEqual([200, "application/octet-stream", "300", "public, max-age=86400, immutable"]);
    expect(Buffer.from(await b.arrayBuffer())).toEqual(bin);
    const s = await fetch(`${base}/releases/0.1.108/orcie-0.1.108-linux-arm64.sha256`);
    expect([s.status, s.headers.get("content-type"), await s.text()]).toEqual([200, "text/plain; charset=utf-8", "cd".repeat(32) + "  orcie-0.1.108-linux-arm64\n"]);
    const r = await fetch(`${base}/releases/0.1.108/orcie-0.1.108-linux-arm64`, { headers: { range: "bytes=10-19" } });
    expect([r.status, r.headers.get("content-range")]).toEqual([206, "bytes 10-19/300"]);
    expect(Buffer.from(await r.arrayBuffer())).toEqual(bin.subarray(10, 20));
    expect((await fetch(`${base}/releases/0.1.108/orcie-0.1.108-darwin-x64`)).status).toBe(404); // in the layout, not in the folder
  });

  it("the cloud serves it only with ORCIE_CLOUD_RELEASES_DIR, which must be a folder", async () => {
    const { dir } = folder();
    const boot = async (releasesDir?: string) => {
      const c = makeCloud();
      const { server } = createCloudServer({ store: c.store, ...(releasesDir ? { releasesDir } : {}) });
      await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
      closers.push(() => { server.close(); c.store.close(); });
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    expect((await fetch(`${await boot(dir)}/releases/LATEST`)).status).toBe(200);
    expect((await fetch(`${await boot()}/releases/LATEST`)).status).toBe(404);
    expect(() => loadConfig({ ...minimal(), ORCIE_CLOUD_RELEASES_DIR: join(dir, "missing") })).toThrow(ConfigError);
    expect(loadConfig({ ...minimal(), ORCIE_CLOUD_RELEASES_DIR: dir }).releasesDir).toBe(dir);
  });
});
