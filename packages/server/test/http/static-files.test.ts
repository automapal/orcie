import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { pickEncoding, staticCacheControl } from "../../src/adapters/http/static-files.js";

describe("pickEncoding", () => {
  it("prefers br, honours q-values and *", () => {
    expect(pickEncoding("gzip, deflate, br")).toBe("br");
    expect(pickEncoding("gzip")).toBe("gzip");
    expect(pickEncoding("br;q=0, gzip")).toBe("gzip");
    expect(pickEncoding("br;q=0.5, gzip;q=0.9")).toBe("gzip");
    expect(pickEncoding("gzip;q=0, br;q=0")).toBeUndefined();
    expect(pickEncoding("*")).toBe("br");
    expect(pickEncoding("*;q=0, gzip")).toBe("gzip");
    expect(pickEncoding("identity")).toBeUndefined();
    expect(pickEncoding(undefined)).toBeUndefined();
    expect(pickEncoding("")).toBeUndefined();
    expect(pickEncoding("br;q=abc, gzip")).toBe("gzip");
    expect(pickEncoding(" BR ; Q=1 ")).toBe("br");
  });
  it("caches hashed assets for a year and revalidates the rest", () => {
    expect(staticCacheControl("/assets/index-abc.js")).toBe("no-cache"); // a 3-character "hash" isn't one
    expect(staticCacheControl("/favicon.svg")).toBe("no-cache");
    // Only Vite's name-HASH.ext counts as hashed; a hand-added file in /assets/ is revalidated (QA on #126).
    expect(staticCacheControl("/assets/index-B8wcaAT4.js")).toBe("public, max-age=31536000, immutable");
    expect(staticCacheControl("/assets/logo.png")).toBe("no-cache");
    expect(staticCacheControl("/assets/readme.txt")).toBe("no-cache");
  });
});

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

type Got = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };
const get = (url: string, headers: Record<string, string> = {}) => new Promise<Got>((ok, bad) => {
  http.get(url, { headers }, (res) => {
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
  }).on("error", bad);
});

describe("static files", () => {
  async function serve() {
    dir = mkdtempSync(join(tmpdir(), "orcie-static-"));
    const web = join(dir, "web"), assets = join(web, "assets");
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(web, "index.html"), "<!doctype html><p>shell</p>");
    writeFileSync(join(assets, "app-Ab12Cd34.js"), "console.log('plain')");
    writeFileSync(join(assets, "app-Ab12Cd34.js.br"), "BR-BYTES");
    writeFileSync(join(assets, "app-Ab12Cd34.js.gz"), (await import("node:zlib")).gzipSync("console.log('plain')"));
    writeFileSync(join(assets, "only-Ab12Cd34.css"), "p{}");
    // A .br that points outside the web folder is never sent.
    writeFileSync(join(dir, "secret.txt"), "outside");
    writeFileSync(join(assets, "esc-Ab12Cd34.js"), "ok");
    symlinkSync(join(dir, "secret.txt"), join(assets, "esc-Ab12Cd34.js.br"));
    srv = await startServer({ port: 0, dataDir: join(dir, "data"), webDir: web, testLogin: true });
    return srv.url;
  }

  it("sends the build's .br or .gz for a hashed asset, with a year's cache and Vary", async () => {
    const url = await serve();
    const br = await get(`${url}/assets/app-Ab12Cd34.js`, { "accept-encoding": "gzip, br" });
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.body.toString()).toBe("BR-BYTES");
    expect(br.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(br.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(br.headers["vary"]).toBe("Accept-Encoding");

    const gz = await get(`${url}/assets/app-Ab12Cd34.js`, { "accept-encoding": "br;q=0, gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(gz.body).toString()).toBe("console.log('plain')");

    const plain = await get(`${url}/assets/app-Ab12Cd34.js`, { "accept-encoding": "identity" });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString()).toBe("console.log('plain')");
    expect(plain.headers["vary"]).toBe("Accept-Encoding");

    const noPacked = await get(`${url}/assets/only-Ab12Cd34.css`, { "accept-encoding": "br" });
    expect(noPacked.headers["content-encoding"]).toBeUndefined();
    expect(noPacked.body.toString()).toBe("p{}");
  });

  it("never follows a packed file out of the web folder", async () => {
    const url = await serve();
    const r = await get(`${url}/assets/esc-Ab12Cd34.js`, { "accept-encoding": "br" });
    expect(r.headers["content-encoding"]).toBeUndefined();
    expect(r.body.toString()).toBe("ok");
  });

  it("revalidates the page shell every time, and an unknown asset gets the shell without the long cache", async () => {
    const url = await serve();
    const shell = await get(`${url}/c/some-room`, { "accept-encoding": "br" });
    expect(shell.body.toString()).toContain("shell");
    expect(shell.headers["cache-control"]).toBe("no-cache");
    expect(shell.headers["content-encoding"]).toBeUndefined();
    const missing = await get(`${url}/assets/gone-123.js`, { "accept-encoding": "br" });
    expect(missing.headers["cache-control"]).toBe("no-cache");
    expect(missing.headers["vary"]).toBeUndefined();
    // The API keeps no-store.
    const api = await get(`${url}/api/health`);
    expect(api.headers["cache-control"]).toBe("no-store");
  });
});
