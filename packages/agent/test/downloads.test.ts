// #568: the agent's side of a browser download. The server pushes what the sidecar listed; this side re-checks the name, the cap
// and the free space on every write and never writes over a file or through a link.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toolAllowed, withDecide, type TurnFn } from "../src/claude.js";
import { DownloadRefused, writeDownload } from "../src/files.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const MB = 1024 * 1024;
let dir = "";
let server: ReturnType<typeof createAgentService> | undefined;
const fresh = () => { dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-dl-"))); return dir; };
afterEach(() => { server?.close(); server = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const refusal = (f: () => unknown) => { try { f(); } catch (e) { return e as DownloadRefused; } throw new Error("not refused"); };
const plenty = () => 1e12;

describe("writeDownload", () => {
  it("writes downloads/<name>, mode 600, and creates the folder", () => {
    const root = fresh();
    const p = writeDownload(join(root, "downloads"), "report 1.pdf", Buffer.from("pdf"), MB, plenty);
    expect(readFileSync(p, "utf8")).toBe("pdf");
    expect(statSync(p).mode & 0o777).toBe(0o600);
  });
  it("refuses a name that is not one the sidecar lists: slash, leading dot, empty, long", () => {
    const root = fresh();
    for (const n of ["../x", "a/b", ".hidden", "", "a".repeat(101), "a\0b", ".part"]) expect(refusal(() => writeDownload(join(root, "downloads"), n, Buffer.from("x"), MB, plenty)).code).toBe("bad_name");
  });
  it("refuses over the per-file cap and over the free space, writing nothing", () => {
    const root = fresh();
    const big = refusal(() => writeDownload(join(root, "downloads"), "a.bin", Buffer.alloc(MB + 1), MB, plenty));
    expect([big.code, big.status, big.message]).toEqual(["too_large", 413, "over the 1 MB per-file cap"]);
    const q = refusal(() => writeDownload(join(root, "downloads"), "a.bin", Buffer.alloc(10), MB, () => 5));
    expect([q.code, q.status, q.message]).toEqual(["quota", 507, "would pass your storage quota"]);
    expect(existsSync(join(root, "downloads", "a.bin"))).toBe(false);
  });
  it("never writes over an existing file or through a link", () => {
    const root = fresh();
    const d = join(root, "downloads");
    writeDownload(d, "a.txt", Buffer.from("one"), MB, plenty);
    expect(refusal(() => writeDownload(d, "a.txt", Buffer.from("two"), MB, plenty)).code).toBe("conflict");
    expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("one");
    const target = join(root, "target.txt"); writeFileSync(target, "keep");
    symlinkSync(target, join(d, "l.txt"));
    expect(refusal(() => writeDownload(d, "l.txt", Buffer.from("evil"), MB, plenty)).code).toBe("conflict");
    expect(readFileSync(target, "utf8")).toBe("keep");
  });
  it("refuses a downloads folder that is a link", () => {
    const root = fresh();
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "downloads"));
    expect(() => writeDownload(join(root, "downloads"), "a.txt", Buffer.from("x"), MB, plenty)).toThrow(/plain folder/);
    expect(existsSync(join(root, "elsewhere", "a.txt"))).toBe(false);
  });
});

describe("PUT /downloads/<name>", () => {
  it("needs the agent token, takes the cap from the request, and answers a refusal with its code", async () => {
    const root = fresh();
    const runner: TurnFn = async function* () { yield { type: "text", text: "ok" }; };
    server = createAgentService({ token: TOKEN, downloadsDir: join(root, "downloads"), storageRoot: root, runner: withDecide(runner, toolAllowed) });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await fetch(`${url}/downloads/a.txt?max=${MB}`, { method: "PUT", body: "x" })).status).toBe(401);
    expect((await fetch(`${url}/downloads/a.txt`, { method: "PUT", headers: auth, body: "x" })).status).toBe(400);
    const ok = await fetch(`${url}/downloads/a.txt?max=${MB}`, { method: "PUT", headers: auth, body: "hello" });
    expect(ok.status).toBe(200);
    expect(readFileSync(join(root, "downloads", "a.txt"), "utf8")).toBe("hello");
    const again = await fetch(`${url}/downloads/a.txt?max=${MB}`, { method: "PUT", headers: auth, body: "x" });
    expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([409, "conflict"]);
    const over = await fetch(`${url}/downloads/b.bin?max=4`, { method: "PUT", headers: auth, body: "too long" });
    expect([over.status, ((await over.json()) as { code: string }).code]).toEqual([413, "too_large"]);
    expect(existsSync(join(root, "downloads", "b.bin"))).toBe(false);
    const dot = await fetch(`${url}/downloads/${encodeURIComponent(".x")}?max=${MB}`, { method: "PUT", headers: auth, body: "x" });
    expect(dot.status).toBe(400);
  });
  it("DELETE /downloads needs the token and empties the folder, links unfollowed, folder kept", async () => {
    const root = fresh();
    const outside = join(root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "keep.txt"), "k");
    const dl = join(root, "downloads"); mkdirSync(dl); writeFileSync(join(dl, "a.txt"), "x"); mkdirSync(join(dl, "sub")); writeFileSync(join(dl, "sub", "b"), "y"); symlinkSync(outside, join(dl, "ln"));
    const runner: TurnFn = async function* () { yield { type: "text", text: "ok" }; };
    server = createAgentService({ token: TOKEN, downloadsDir: dl, storageRoot: root, runner: withDecide(runner, toolAllowed) });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${url}/downloads`, { method: "DELETE" })).status).toBe(401);
    expect(existsSync(join(dl, "a.txt"))).toBe(true);
    const r = await fetch(`${url}/downloads`, { method: "DELETE", headers: { Authorization: `Bearer ${TOKEN}` } });
    expect([r.status, await r.json()]).toEqual([200, { removed: 3 }]);
    expect(existsSync(dl)).toBe(true); expect(existsSync(join(dl, "a.txt"))).toBe(false); expect(existsSync(join(dl, "ln"))).toBe(false);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("k");
  });
});
