// #568: the agent's side of a browser download. The server pushes what the sidecar listed; this side re-checks the name, the cap
// and the free space on every write and never writes over a file or through a link.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toolAllowed, withDecide, type TurnFn } from "../src/claude.js";
import { safeName } from "../../browser/src/downloads.mjs";
import { DownloadRefused, validDownloadName, writeDownloadStream } from "../src/files.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const MB = 1024 * 1024;
let dir = "";
let server: ReturnType<typeof createAgentService> | undefined;
const fresh = () => { dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-dl-"))); return dir; };
afterEach(() => { server?.close(); server = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const refusal = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { return e as DownloadRefused; } throw new Error("not refused"); };
async function* chunks(...b: Buffer[]) { for (const c of b) yield c; }
const writeDownload = (d: string, n: string, b: Buffer, max: number, free: (d: string) => number) => writeDownloadStream(d, n, chunks(b), max, free).then((r) => r.path);
const plenty = () => 1e12;

describe("writeDownloadStream", () => {
  it("writes downloads/<name>, mode 600, and creates the folder", async () => {
    const root = fresh();
    const p = await writeDownload(join(root, "downloads"), "report 1.pdf", Buffer.from("pdf"), MB, plenty);
    expect(readFileSync(p, "utf8")).toBe("pdf");
    expect(statSync(p).mode & 0o777).toBe(0o600);
  });
  it("refuses a name that is not one the sidecar lists: slash, leading dot, empty, long", async () => {
    const root = fresh();
    for (const n of ["../x", "a/b", ".hidden", "", "a".repeat(121), "a\0b", ".part", "a\\b", " lead", "two  spaces"]) expect((await refusal(() => writeDownload(join(root, "downloads"), n, Buffer.from("x"), MB, plenty))).code).toBe("bad_name");
  });
  it("accepts exactly the names the sidecar's safeName makes (any language, ( ) [ ] + , &), and no others", async () => {
    const root = fresh();
    const raw = ["报告 (1).pdf", "a[1]+b, c&d.txt", "../../etc/passwd", "con<>:\"|?*.txt", "  .hidden  ", "x".repeat(300) + ".tar.gz", "tab\tname", "a/b\\c", "", "..", "ünï cödé.pdf"];
    const taken = new Set<string>(); for (const r of raw) { const n = safeName(r, taken); taken.add(n); expect(validDownloadName(n)).toBe(true); await writeDownload(join(root, "downloads"), n, Buffer.from("x"), MB, plenty); }
    expect(validDownloadName(safeName("a.txt", new Set(["a.txt"])))).toBe(true);
  });
  it("streams: a body that passes the cap or the space part-way leaves no partial file; an aborted body too", async () => {
    const root = fresh(); const d = join(root, "downloads");
    const over = await refusal(() => writeDownloadStream(d, "p.bin", chunks(Buffer.alloc(3), Buffer.alloc(3)), 4, plenty));
    expect([over.code, over.status]).toEqual(["too_large", 413]);
    const full = await refusal(() => writeDownloadStream(d, "q.bin", chunks(Buffer.alloc(3), Buffer.alloc(3)), MB, () => 4));
    expect([full.code, full.status]).toEqual(["quota", 507]);
    async function* aborted() { yield Buffer.from("a"); throw new Error("aborted"); }
    await expect(writeDownloadStream(d, "r.bin", aborted(), MB, plenty)).rejects.toThrow("aborted");
    expect(["p.bin", "q.bin", "r.bin"].some((n) => existsSync(join(d, n)))).toBe(false);
  });
  it("refuses over the per-file cap and over the free space, writing nothing", async () => {
    const root = fresh();
    const big = await refusal(() => writeDownload(join(root, "downloads"), "a.bin", Buffer.alloc(MB + 1), MB, plenty));
    expect([big.code, big.status, big.message]).toEqual(["too_large", 413, "over the 1 MB per-file cap"]);
    const q = await refusal(() => writeDownload(join(root, "downloads"), "a.bin", Buffer.alloc(10), MB, () => 5));
    expect([q.code, q.status, q.message]).toEqual(["quota", 507, "would pass your storage quota"]);
    expect(existsSync(join(root, "downloads", "a.bin"))).toBe(false);
  });
  it("never writes over an existing file or through a link", async () => {
    const root = fresh();
    const d = join(root, "downloads");
    await writeDownload(d, "a.txt", Buffer.from("one"), MB, plenty);
    expect((await refusal(() => writeDownload(d, "a.txt", Buffer.from("two"), MB, plenty))).code).toBe("conflict");
    expect(readFileSync(join(d, "a.txt"), "utf8")).toBe("one");
    const target = join(root, "target.txt"); writeFileSync(target, "keep");
    symlinkSync(target, join(d, "l.txt"));
    expect((await refusal(() => writeDownload(d, "l.txt", Buffer.from("evil"), MB, plenty))).code).toBe("conflict");
    expect(readFileSync(target, "utf8")).toBe("keep");
  });
  it("refuses a downloads folder that is a link", async () => {
    const root = fresh();
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "downloads"));
    await expect(writeDownload(join(root, "downloads"), "a.txt", Buffer.from("x"), MB, plenty)).rejects.toThrow(/plain folder/);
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
    for (const bad of ["0", "-1", "1.5", "1e400"]) expect((await fetch(`${url}/downloads/a.txt?max=${bad}`, { method: "PUT", headers: auth, body: "x" })).status).toBe(400);
    // #633: no fixed 10 GB ceiling: a cap of 15 GB is taken (the quota still bounds what is written)
    const big = await fetch(`${url}/downloads/big.bin?max=${15 * 1024 * MB}`, { method: "PUT", headers: auth, body: "fifteen" });
    expect(big.status).toBe(200); expect(readFileSync(join(root, "downloads", "big.bin"), "utf8")).toBe("fifteen");
    const ok = await fetch(`${url}/downloads/a.txt?max=${MB}`, { method: "PUT", headers: auth, body: "hello" });
    expect(ok.status).toBe(200);
    expect(readFileSync(join(root, "downloads", "a.txt"), "utf8")).toBe("hello");
    const again = await fetch(`${url}/downloads/a.txt?max=${MB}`, { method: "PUT", headers: auth, body: "x" });
    expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([409, "conflict"]);
    const over = await fetch(`${url}/downloads/b.bin?max=4`, { method: "PUT", headers: auth, body: "too long" });
    expect([over.status, ((await over.json()) as { code: string }).code]).toEqual([413, "too_large"]);
    expect(existsSync(join(root, "downloads", "b.bin"))).toBe(false);
    const bad = await fetch(`${url}/downloads/%E0%A4%A?max=${MB}`, { method: "PUT", headers: auth, body: "x" });
    expect([bad.status, ((await bad.json()) as { code: string }).code]).toEqual([400, "bad_name"]);
    const cjk = await fetch(`${url}/downloads/${encodeURIComponent("报告 (1).pdf")}?max=${MB}`, { method: "PUT", headers: auth, body: "x" });
    expect(cjk.status).toBe(200);
    expect(existsSync(join(root, "downloads", "报告 (1).pdf"))).toBe(true);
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
