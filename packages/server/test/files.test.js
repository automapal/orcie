// G5: files in conversations (spec 03.5, D15, contract files.ts), through the real server. QA's G5 list: limits enforced while
// the upload streams, the type read from the bytes, HTML and SVG never inline, random stored ids, cleaned names, the same 404
// for a missing or forbidden file, attachments only of this conversation and only once.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_LIMITS, FILE_URL_PATTERN } from "@orcie/contract";
import { startServer } from "../src/adapters/http/server.js";
import { cleanFileName, contentDisposition, detectType, UPLOAD_DRAIN_BYTES, uploadBudget } from "../src/domain/files.js";
import { openFileDisk } from "../src/adapters/file-disk.js";
import { PassThrough } from "node:stream";
import { ownerSession } from "./browser-auth.js";
let dir;
let srv;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-files-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
const login = () => ownerSession(srv.url, dir, false);
const upload = (s, body, name, conversationId = "dm-echo", extra = {}) => fetch(`${srv.url}/api/files?conversationId=${conversationId}`, { method: "POST", body: new Uint8Array(body),
    headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "application/octet-stream", ...(name !== undefined ? { "x-orcie-file-name": encodeURIComponent(name) } : {}), ...extra } });
const post = (s, text, attachmentIds, cid = "dm-echo", clientMessageId = `m${Math.random().toString(36).slice(2, 10)}`) => fetch(`${srv.url}/api/conversations/${cid}/messages`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ text, clientMessageId, attachmentIds }) });
const stored = () => readdirSync(join(dir, "files"));
describe("G5 files: upload", () => {
    it("stores the bytes under a random id, reads the type from the bytes, keeps a cleaned name, and answers the contract's shape", async () => {
        const s = await login();
        const r = await upload(s, PNG, "../../etc/pass\u202ewd.png", "dm-echo", { "content-type": "text/html" });
        expect(r.status).toBe(201);
        const f = await r.json();
        expect(Object.keys(f).sort()).toEqual(["contentType", "conversationId", "id", "name", "size", "url"]);
        expect(f).toMatchObject({ conversationId: "dm-echo", contentType: "image/png", name: "passwd.png", size: PNG.length });
        expect(f["url"]).toMatch(FILE_URL_PATTERN);
        expect(f["url"]).toBe(`/api/files/${f["id"]}`);
        expect(stored()).toEqual([f["id"]]); // the name never reaches the disk
        expect(statSync(join(dir, "files", String(f["id"]))).mode & 0o777).toBe(0o600);
        expect(statSync(join(dir, "files")).mode & 0o777).toBe(0o700);
    });
    it("refuses an upload over 25 MB part way, by declared length and by the bytes counted, and keeps nothing", async () => {
        const s = await login();
        expect((await upload(s, Buffer.alloc(10), "x", "dm-echo", { "content-length": String(FILE_LIMITS.maxBytes + 1) }).catch(() => undefined))?.status ?? 413).toBe(413);
        // chunked, no length: refused while streaming
        const st = await new Promise((done) => {
            const u = new URL(`${srv.url}/api/files?conversationId=dm-echo`);
            const rq = request(u, { method: "POST", headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "transfer-encoding": "chunked" } }, (res) => { res.resume(); done(res.statusCode ?? 0); });
            rq.on("error", () => done(-1));
            const chunk = Buffer.alloc(1024 * 1024, 0x61);
            let sent = 0;
            const pump = () => { while (sent < FILE_LIMITS.maxBytes + 2 * chunk.length) {
                sent += chunk.length;
                if (!rq.write(chunk)) {
                    rq.once("drain", pump);
                    return;
                }
            } rq.end(); };
            pump();
        });
        expect([413, -1]).toContain(st); // the server may close before the client finishes writing
        expect(stored()).toEqual([]);
        const ok = await upload(s, Buffer.alloc(FILE_LIMITS.maxBytes, 0x61), "max.txt");
        expect(ok.status).toBe(201);
    }, 60_000);
    it("needs the CSRF token, the owner and a conversation the owner can see; an archived room is 409", async () => {
        const s = await login();
        expect((await upload({ ...s, csrf: "nope" }, PNG, "a.png")).status).toBe(403);
        expect((await fetch(`${srv.url}/api/files?conversationId=dm-echo`, { method: "POST", body: PNG })).status).toBe(401);
        expect((await upload(s, PNG, "a.png", "no-such-room")).status).toBe(404);
        expect((await upload(s, PNG, "a.png", "../x")).status).toBe(404);
        expect(stored()).toEqual([]);
    });
});
describe("G5 files: attaching", () => {
    it("attaches uploads of this conversation once; the message carries them, live and on reload", async () => {
        const s = await login();
        const a = await (await upload(s, PNG, "a.png")).json();
        const b = await (await upload(s, Buffer.from("hello"), "b.txt")).json();
        const r = await post(s, "two files", [a.id, b.id]);
        expect(r.status).toBe(201);
        const m = (await r.json()).message;
        expect(m.attachments).toEqual([
            { url: a.url, contentType: "image/png", name: "a.png", size: PNG.length },
            { url: `/api/files/${b.id}`, contentType: "text/plain; charset=utf-8", name: "b.txt", size: 5 },
        ]);
        const list = await (await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { headers: { cookie: s.cookie } })).json();
        expect(list.messages.find((x) => x.seq === m.seq).attachments).toEqual(m.attachments);
        // already attached: refused, and nothing is posted
        const again = await post(s, "again", [a.id]);
        expect(again.status).toBe(400);
        expect(await again.json()).toMatchObject({ code: "bad_attachment" });
    });
    it("refuses unknown ids, another conversation's upload, duplicates, more than 10 and malformed ids; nothing is posted", async () => {
        const s = await login();
        const other = await (await upload(s, PNG, "o.png", "general")).json();
        const mine = await (await upload(s, PNG, "m.png")).json();
        const before = (await (await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { headers: { cookie: s.cookie } })).json()).messages.length;
        for (const ids of [[other.id], ["f_" + "A".repeat(22)], [mine.id, mine.id], Array(11).fill(mine.id), ["x"], ["../etc"]]) {
            const r = await post(s, "x", ids);
            expect(r.status, JSON.stringify(ids)).toBe(400);
            expect((await r.json()).code).toBe("bad_attachment");
        }
        const after = (await (await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { headers: { cookie: s.cookie } })).json()).messages.length;
        expect(after).toBe(before);
        expect((await post(s, "ok", [mine.id])).status).toBe(201); // still unused after the refusals
    });
    it("an upload never attached is deleted after 24 hours, bytes and row; an attached one stays", async () => {
        const s = await login();
        const loose = await (await upload(s, PNG, "l.png")).json();
        const kept = await (await upload(s, PNG, "k.png")).json();
        expect((await post(s, "keep", [kept.id])).status).toBe(201);
        await srv.stop();
        srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(Date.now() + 25 * 60 * 60 * 1000) } });
        expect(stored()).toEqual([kept.id]);
        expect(existsSync(join(dir, "files", loose.id))).toBe(false);
    });
});
describe("G5 files: serving", () => {
    it("serves an allowed image inline and everything else as a download, with nosniff and a sandbox CSP", async () => {
        const s = await login();
        const img = await (await upload(s, PNG, "pic.png")).json();
        const r = await fetch(`${srv.url}${img.url}`, { headers: { cookie: s.cookie } });
        expect(r.status).toBe(200);
        expect(Buffer.from(await r.arrayBuffer())).toEqual(PNG);
        expect(r.headers.get("content-type")).toBe("image/png");
        expect(r.headers.get("x-content-type-options")).toBe("nosniff");
        expect(r.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
        expect(r.headers.get("content-disposition")).toBe(`inline; filename="pic.png"; filename*=UTF-8''pic.png`);
    });
    it("an HTML file and an SVG are stored as application/octet-stream and always download", async () => {
        const s = await login();
        for (const [body, name] of [["<!doctype html><script>alert(1)</script>", "page.html"], ["<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>", "pic.svg"], ["\ufeff  <?xml version='1.0'?><a/>", "x.xml"]]) {
            const f = await (await upload(s, Buffer.from(body), name)).json();
            expect(f.contentType, name).toBe("application/octet-stream");
            const r = await fetch(`${srv.url}${f.url}`, { headers: { cookie: s.cookie } });
            expect(r.headers.get("content-type")).toBe("application/octet-stream");
            expect(r.headers.get("content-disposition")).toMatch(/^attachment; /);
            expect(r.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
        }
    });
    it("the same 404 for a missing id and a malformed one, 401 with no session; a name cannot break the header", async () => {
        const s = await login();
        const f = await (await upload(s, Buffer.from("x"), "a\"b\r\nSet-Cookie: x=1 ü.txt")).json();
        expect(f.name).toBe("a\"bSet-Cookie: x=1 ü.txt"); // controls stripped; the rest is only ever shown
        const r = await fetch(`${srv.url}${f.url}`, { headers: { cookie: s.cookie } });
        expect(r.headers.get("content-disposition")).toBe(`attachment; filename="abSet-Cookie: x=1 .txt"; filename*=UTF-8''a%22bSet-Cookie%3A%20x%3D1%20%C3%BC.txt`);
        expect(r.headers.get("set-cookie")).toBeNull();
        const missing = await fetch(`${srv.url}/api/files/f_${"A".repeat(22)}`, { headers: { cookie: s.cookie } });
        const bad = await fetch(`${srv.url}/api/files/nope`, { headers: { cookie: s.cookie } });
        expect(missing.status).toBe(404);
        expect(bad.status).toBe(404);
        expect(await missing.text()).toBe(await bad.text());
        expect((await fetch(`${srv.url}${f.url}`)).status).toBe(401);
    });
    it("a signed-in member gets the same answer as for an unknown id (404 once approved, the gate's 403 while pending); the owner's copy is never cached", async () => {
        const s = await login();
        const f = await (await upload(s, PNG, "p.png")).json();
        const own = await fetch(`${srv.url}${f.url}`, { headers: { cookie: s.cookie } });
        expect(own.status).toBe(200);
        expect(own.headers.get("cache-control")).toBe("private, no-store");
        const token = readFileSync(join(dir, "service-token"), "utf8").trim();
        const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
        const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0];
        expect(cookie).not.toBe("");
        const unknown = `/api/files/f_${"B".repeat(22)}`;
        const check = async (status) => {
            const a = await fetch(`${srv.url}${f.url}`, { headers: { cookie } });
            const b = await fetch(`${srv.url}${unknown}`, { headers: { cookie } });
            expect([a.status, b.status]).toEqual([status, status]);
            expect(await a.text()).toBe(await b.text());
            expect(a.headers.get("content-type")).toBe(b.headers.get("content-type"));
        };
        await check(403); // pending: the app-wide gate answers before the route, alike for any id
        const me = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json();
        const ok = await fetch(`${srv.url}/api/people/${me.personId}`, { method: "PATCH", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ state: "approved" }) });
        expect(ok.status).toBe(200);
        await check(404); // approved, but not in the conversation
    });
    it("the page's flag says files are on", async () => {
        const s = await login();
        expect((await (await fetch(`${srv.url}/api/session`, { headers: { cookie: s.cookie } })).json()).features.files).toBe(true);
    });
});
describe("G5 files: pure rules", () => {
    it("cleanFileName: base name only, no controls, bidi or zero-width characters, at most 120 code points, never empty", () => {
        expect(cleanFileName(encodeURIComponent("../../a/b\\c.txt"))).toBe("c.txt");
        expect(cleanFileName(encodeURIComponent("invoice\u202etxt.exe"))).toBe("invoicetxt.exe");
        expect(cleanFileName(encodeURIComponent("a\u200bb\u2066c\ufeff\u0000d\u00ade\u061cf\u180eg\u2060h"))).toBe("abcdefgh");
        for (const x of ["..", ".", "", "%E0%A4%A", "/", undefined])
            expect(cleanFileName(x)).toBe("file");
        expect([...cleanFileName(encodeURIComponent("😀".repeat(200)))].length).toBe(120);
    });
    it("detectType: from the bytes only; markup is never text", () => {
        expect(detectType(PNG)).toBe("image/png");
        expect(detectType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
        expect(detectType(Buffer.from("GIF89a..."))).toBe("image/gif");
        expect(detectType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
        expect(detectType(Buffer.from("%PDF-1.7"))).toBe("application/pdf");
        expect(detectType(Buffer.from("plain words, ü"))).toBe("text/plain; charset=utf-8");
        expect(detectType(Buffer.from("  <html>"))).toBe("application/octet-stream");
        expect(detectType(Buffer.from([0x61, 0, 0x62]))).toBe("application/octet-stream");
        expect(detectType(Buffer.from([0xc3]))).toBe("application/octet-stream");
        expect(detectType(Buffer.concat([Buffer.from("ab"), Buffer.from("ü").subarray(0, 1)]))).toBe("text/plain; charset=utf-8"); // cut mid-character
        expect(detectType(Buffer.alloc(0))).toBe("application/octet-stream");
    });
    it("contentDisposition: an ASCII fallback with nothing that can end the header, and the full name encoded", () => {
        expect(contentDisposition("attachment", "a\"b;c.txt")).toBe(`attachment; filename="ab;c.txt"; filename*=UTF-8''a%22b%3Bc.txt`);
        expect(contentDisposition("inline", "ü")).toBe(`inline; filename="file"; filename*=UTF-8''%C3%BC`);
        expect(readFileSync).toBeDefined();
    });
});
/** Streams `total` bytes in 1 MB chunks (declared length or chunked); resolves with the status (or -1) and the bytes the client
 *  had written when the server ended the connection (the socket's close: a request's own close fires when the answer ends). */
function bigUpload(base, s, total, declare) {
    return new Promise((done) => {
        const u = new URL(`${base}/api/files?conversationId=dm-echo`);
        const headers = { cookie: s.cookie, "x-csrf-token": s.csrf, connection: "keep-alive", ...(declare ? { "content-length": String(total) } : { "transfer-encoding": "chunked" }) };
        let status = -1;
        let written = 0;
        let ended = false;
        const rq = request(u, { method: "POST", headers, agent: false }, (res) => { status = res.statusCode ?? -1; res.resume(); });
        rq.on("error", () => undefined);
        rq.on("socket", (sock) => sock.on("close", () => { if (!ended) {
            ended = true;
            done({ status, written });
        } }));
        const chunk = Buffer.alloc(1024 * 1024, 0x61);
        const pump = () => { while (written < total && !rq.destroyed && !(rq.socket?.destroyed)) {
            written += chunk.length;
            if (!rq.write(chunk)) {
                rq.once("drain", pump);
                return;
            }
        } if (written >= total)
            rq.end(); };
        pump();
    });
}
describe("G5 files: refused uploads and the instance total (#83, #84)", () => {
    it("#83: a refused upload is answered, then cut off; a 200 MB one is not read in full", async () => {
        const s = await login();
        const total = 200 * 1024 * 1024;
        for (const declare of [false, true]) {
            const r = await bigUpload(srv.url, s, total, declare);
            expect(r.status, `declared=${declare}: the client sees the refusal before the connection ends`).toBe(413);
            // what the client got written before the server cut it: 25 MB (or nothing, when declared) plus the drain cap and socket buffers
            expect(r.written, `declared=${declare}`).toBeLessThan(FILE_LIMITS.maxBytes + UPLOAD_DRAIN_BYTES + 32 * 1024 * 1024);
        }
        expect(stored()).toEqual([]);
        const ok = await upload(s, PNG, "after.png"); // the server is fine afterwards
        expect(ok.status).toBe(201);
    }, 60_000);
    it("#84: uploads in progress count against the instance total, so parallel ones cannot together pass it", () => {
        let stored = 0;
        const b = uploadBudget(100, () => stored);
        const one = b.start(), two = b.start();
        expect(one.take(60)).toBe(true);
        expect(two.take(30)).toBe(true);
        expect(two.take(20)).toBe(false); // 60 + 30 + 20 > 100, though each alone fits
        expect(b.inProgress()).toBe(90);
        stored += 60;
        one.release(); // committed: its bytes move from in-progress to stored
        expect(b.inProgress()).toBe(30);
        expect(two.take(10)).toBe(true);
        expect(two.take(1)).toBe(false);
        two.release();
        two.release(); // twice is harmless
        expect(b.inProgress()).toBe(0);
        expect(two.take(1)).toBe(false); // a released claim takes nothing more
        expect(b.start().take(40)).toBe(true);
    });
    it("#84: two uploads streaming at once against one budget: one is refused disk_quota, nothing partial is kept", async () => {
        const disk = openFileDisk(dir);
        const b = uploadBudget(30, () => 0);
        // `complete`, as on a real request whose body arrived in full (file-disk treats a close without it as aborted)
        const a = Object.assign(new PassThrough(), { complete: true }), c = Object.assign(new PassThrough(), { complete: true });
        const ca = b.start(), cc = b.start();
        const ra = disk.receive(a, { maxBytes: 1000, take: ca.take }), rc = disk.receive(c, { maxBytes: 1000, take: cc.take });
        a.write(Buffer.alloc(10));
        c.write(Buffer.alloc(10));
        a.write(Buffer.alloc(10));
        c.write(Buffer.alloc(10));
        a.end();
        c.end();
        const [ga, gc] = await Promise.all([ra, rc]);
        expect(ga.ok).toBe(true);
        expect(gc).toEqual({ ok: false, code: "disk_quota" });
        if (ga.ok)
            disk.discard(ga.tmp);
        // the refused one's temporary file is gone too, even though it was refused while the file was still being opened
        await expect.poll(() => readdirSync(join(dir, "files"))).toEqual([]);
    });
});
