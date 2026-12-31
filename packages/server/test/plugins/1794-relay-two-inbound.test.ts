// #1794 §10.2 / §10.3 acceptance [automapal-orcie-be-2]: inbound files through the real server for two plugins on one code path
// (docs/design/d1794-channel-files.md §10.3 "inbound through core for both plugins"; lead #547). The chat-bridge-style plugin
// (acme-chat) fetches `files.example.com/<key>`; the chat-relay-two-style plugin fetches another host
// (files.relay.example) by a query URL, with another key format ("rt:blob/0001"). Core names neither: the same
// `channel.file_get` -> `fetch {saveTo}` -> scan -> store/hold path runs for both. Cases: a saveTo download is stored on the
// tainted guest line; the scan types by bytes (a PDF named .png is stored as .pdf, markup blocked bad_type, over the manifest
// cap blocked too_large, nothing left in quarantine); a zip is held then let in, still tainted; a revoke mid-download aborts
// the vendor GET and empties quarantine. Harness as in be-4's 1794-s2-server.test.ts.
import { createHmac, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o600, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
function tar(files: Array<[string, string | null]>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}

const CAP = 4096;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(56, 1)]);
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n", "latin1"), Buffer.alloc(40, 0x20)]);
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(60, 2)]);
const HTML = Buffer.from("<!DOCTYPE html><html><body><script>alert(1)</script></body></html>");
const BIG = Buffer.concat([PNG, Buffer.alloc(CAP + 100, 3)]);

/** One vendor: its id, file host, key format and download URL shape. Core sees only the manifest and the fetch. */
interface Vendor {
  id: string; host: string; keys: { png: string; pdf: string; html: string; big: string; zip: string };
  url: (key: string) => string; keyOf: (u: URL) => string | undefined;
}
const VENDORS: Vendor[] = [
  {
    id: "acme-chat", host: "files.example.com",
    keys: { png: "k_png", pdf: "k_pdf", html: "k_html", big: "k_big", zip: "k_zip" },
    url: (k) => `https://files.example.com/${k}`, keyOf: (u) => u.pathname.slice(1),
  },
  {
    id: "chat-relay-two", host: "files.relay.example",
    keys: { png: "rt:blob/0001", pdf: "rt:blob/0002", html: "rt:blob/0003", big: "rt:blob/0004", zip: "rt:blob/0005" },
    url: (k) => `https://files.relay.example/v2/blob?id=${encodeURIComponent(k)}&dl=1`,
    keyOf: (u) => (u.pathname === "/v2/blob" && u.searchParams.get("dl") === "1" ? u.searchParams.get("id") ?? undefined : undefined),
  },
];

const manifestOf = (v: Vendor) => ({
  id: v.id, name: v.id, version: "1.0.0", author: "Test", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { hooks: [{ path: "events" }], channels: [{
    id: "groups", label: "Groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.example.com"] }],
    files: { in: true, out: false, maxBytes: CAP },
  }] }, net: ["api.example.com", v.host],
});

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** A stand-in for the plugin container: answers `channel.file_get` by fetching its vendor's URL for the key into the saveRef. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly hooks: Array<Record<string, unknown>> = [];
  readonly fileGets: Array<Record<string, unknown>> = [];
  constructor(readonly spec: PluginProcessSpec, private readonly vendor: Vendor) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      if (m.method === "hook.request") this.hooks.push(m.params as Record<string, unknown>);
      if (m.method === "channel.file_get") {
        const p = m.params as { key: string; saveRef: string };
        this.fileGets.push(p);
        void this.call("fetch", { url: this.vendor.url(p.key), method: "GET", saveTo: p.saveRef })
          .then(() => this.send({ jsonrpc: "2.0", id: m.id, result: {} }));
        return;
      }
      this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "hook.request" ? { status: 200 } : {} });
      if (m.method === "initialize") void (async () => {
        await this.call("register", { port: "hooks", path: "events" });
        await this.call("register", { port: "channels", id: "groups" });
        await this.call("ready", {});
      })();
    } else this.waiting.get(m.id as number)?.(m);
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const CANARY = "canary-secret-value-5e81d0";
const until = async (f: () => boolean | Promise<boolean>) => { for (let i = 0; i < 150 && !(await f()); i++) await new Promise((r) => setTimeout(r, 20)); };

type Request = (a: unknown, u: URL, init: { signal?: AbortSignal }) => Promise<Response>;
/** Server up, the vendor's plugin installed and approved, one room bound, a signed hook verified: ready to deliver. */
async function setUp(v: Vendor, request: Request) {
  const dataDir = tmp("orcie-1794r2-"), keyDir = tmp("orcie-1794r2-key-");
  const procs: FakePlugin[] = [];
  srv = await startServer({
    port: 0, dataDir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
    plugins: {
      processes: (spec) => { const p = new FakePlugin(spec, v); procs.push(p); return p; },
      resolve: async () => ["93.184.216.34"],
      request: request as never,
    },
  });
  const o = await ownerSession(srv.url, dataDir, true);
  const bytes = tar([["orcie-plugin.json", JSON.stringify(manifestOf(v))], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);
  const { privateKey } = generateKeyPairSync("ed25519");
  const fd = new FormData();
  fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
  fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: v.id, version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
  const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
  expect([200, 201]).toContain(up.status);
  expect((await call(o, "POST", `/api/plugins/${v.id}/approve`, { pendingId: (await j(up)).pendingId })).status).toBe(200);
  await until(() => procs.length > 0);
  const plugin = procs.at(-1)!;

  const agent = ((await j(await call(o, "GET", "/api/agents"))).agents as any[])[0];
  const room = (await j(await call(o, "POST", "/api/rooms", { title: "Support", agentIds: [agent.id] }))).id as string;
  expect((await call(o, "PUT", `/api/plugins/${v.id}/channels/tenants`, { tenants: ["T1"] })).status).toBe(200);
  const r = await call(o, "POST", `/api/plugins/${v.id}/channels/bindings`, { channelId: "groups", grant: "discuss", senders: "all",
    groupLabel: "#G1", conversationId: room, agentId: agent.id, tenant: "T1", group: "G1", secrets: { BOT_SECRET: CANARY } });
  expect(r.status).toBe(201);
  const b = (await j(r)).binding as { bindingId: string; hookAddress: string };

  const body = '{"text":"files"}';
  const sig = createHmac("sha256", CANARY).update(body).digest("hex");
  expect((await fetch(`${srv.url}${b.hookAddress}`, { method: "POST", headers: { "content-type": "application/json", "x-sig": sig }, body })).status).toBe(200);
  await until(() => plugin.hooks.length > 0);
  const requestId = plugin.hooks[0]!["requestId"] as string;
  expect((await plugin.call("hook.verify", { requestId, slot: "BOT_SECRET", scheme: { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" } })).result).toEqual({ ok: true });
  const deliver = (text: string, files: Array<{ key: string; name: string }>) => plugin.call("channel.deliver", {
    requestId, channel: "groups", tenant: "T1", group: "G1", event: `e${text.length}`, message: `m${text.length}`, sender: { id: "U1", name: "Ann" }, text, mention: false, files,
  });
  const line = async (text: string) => ((await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[]).find((m) => m.text === text);
  const audit = async () => (await j(await call(o, "GET", `/api/plugins/${v.id}/channels`))).audit as Array<{ kind: string; detail: string }>;
  const quarantine = join(dataDir, "quarantine", b.bindingId);
  return { o, plugin, room, b, deliver, line, audit, quarantine };
}

describe.each(VENDORS)("d1794 §10.2 inbound through core: $id", (v) => {
  /** Serves the vendor's files by its own URL shape; any other host or shape is a 404. */
  const serve = (fetched: string[]): Request => async (_a, u) => {
    fetched.push(u.href);
    const k = u.hostname === v.host ? v.keyOf(u) : undefined;
    const byKey: Record<string, Buffer> = { [v.keys.png]: PNG, [v.keys.pdf]: PDF, [v.keys.html]: HTML, [v.keys.big]: BIG, [v.keys.zip]: ZIP };
    const data = k !== undefined ? byKey[k] : undefined;
    return data ? new Response(new Uint8Array(data), { status: 200 }) : new Response("no", { status: 404 });
  };

  it("saveTo download: the plugin's fetch fills the quarantine copy and the PNG is stored on the tainted guest line", async () => {
    const fetched: string[] = [];
    const s = await setUp(v, serve(fetched));
    expect((await s.deliver("a picture", [{ key: v.keys.png, name: "shot.png" }])).result).toMatchObject({ seq: expect.any(Number) });
    await until(async () => ((await s.line("a picture"))?.attachments ?? []).length > 0);
    const l = await s.line("a picture");
    expect(l).toMatchObject({ senderRole: "guest", tainted: true });
    expect(l.attachments.map((a: any) => [a.name, a.contentType])).toEqual([["shot.png", "image/png"]]);
    // The key went out in the vendor's own format and URL shape, and core handed the plugin a ref, never a path.
    expect(s.plugin.fileGets.map((p) => p.key)).toEqual([v.keys.png]);
    expect(fetched).toEqual([v.url(v.keys.png)]);
    expect(JSON.stringify(s.plugin.fileGets)).not.toContain("quarantine");
    expect((await s.audit()).filter((a) => a.kind === "channel.file_in").map((a) => a.detail.split(" ").slice(-2))).toEqual([["image/png", "ready"]]);
    expect(readdirSync(s.quarantine)).toEqual([]);
  });

  it("scan: a PDF named .png is stored as .pdf; markup is blocked bad_type; over the cap is blocked too_large; quarantine is left empty", async () => {
    const fetched: string[] = [];
    const s = await setUp(v, serve(fetched));
    await s.deliver("three files", [{ key: v.keys.pdf, name: "invoice.png" }, { key: v.keys.html, name: "page.txt" }, { key: v.keys.big, name: "huge.png" }]);
    await until(async () => (await s.audit()).filter((a) => a.kind === "channel.file_in").length === 3);
    const l = await s.line("three files");
    expect(l).toMatchObject({ senderRole: "guest", tainted: true });
    expect(l.attachments.map((a: any) => [a.name, a.contentType])).toEqual([["invoice.pdf", "application/pdf"]]);
    const tails = (await s.audit()).filter((a) => a.kind === "channel.file_in").map((a) => a.detail.split(" ").slice(5).join(" ")).sort();
    expect(tails).toEqual(["blocked bad_type", "blocked too_large", "ready"]);
    // A blocked file is neither held nor kept.
    expect((await j(await call(s.o, "GET", `/api/channels/bindings/${s.b.bindingId}/held-files`))).files).toEqual([]);
    expect(readdirSync(s.quarantine)).toEqual([]);
    expect(JSON.stringify(await s.audit())).not.toContain(CANARY);
  });

  it("a zip is held, then let in by the owner: 200 {attachment}, on the line, still tainted, audited let_in", async () => {
    const s = await setUp(v, serve([]));
    await s.deliver("an archive", [{ key: v.keys.zip, name: "logs" }]);
    const held = async () => (await j(await call(s.o, "GET", `/api/channels/bindings/${s.b.bindingId}/held-files`))).files as any[];
    await until(async () => (await held()).length === 1);
    const [f] = await held();
    expect(f).toMatchObject({ bindingId: s.b.bindingId, conversationId: s.room, name: "logs.zip", contentType: "application/zip", size: ZIP.length });
    expect((await s.line("an archive"))?.attachments ?? []).toEqual([]);

    const ok = await call(s.o, "POST", `/api/channels/bindings/${s.b.bindingId}/held-files/${f.id}/let-in`);
    expect(ok.status).toBe(200);
    expect((await j(ok)).attachment).toMatchObject({ id: f.id, state: "ready", name: "logs.zip", tainted: true, fileId: expect.stringMatching(/^f_/) });
    const l = await s.line("an archive");
    expect(l).toMatchObject({ senderRole: "guest", tainted: true });
    expect(l.attachments.map((a: any) => a.name)).toEqual(["logs.zip"]);
    expect((await held())).toEqual([]);
    const again = await call(s.o, "POST", `/api/channels/bindings/${s.b.bindingId}/held-files/${f.id}/let-in`);
    expect(again.status).toBe(409);
    const audit = await s.audit();
    expect(audit.filter((a) => a.kind === "channel.file_release").map((a) => a.detail.split(" ").slice(0, 4))).toEqual([[v.id, s.b.bindingId, f.id, "let_in"]]);
    expect(audit.filter((a) => a.kind === "channel.file_in").map((a) => a.detail.split(" ").at(-1))).toEqual(["ready", "held"]);
  });

  it("a revoke mid-download aborts the vendor GET and empties quarantine", async () => {
    const signals: AbortSignal[] = [];
    const urls: string[] = [];
    let sent = 0;
    const s = await setUp(v, async (_a, u, init) => {
      urls.push(u.href);
      if (init.signal) signals.push(init.signal);
      // A body that never ends: the first bytes come, then nothing.
      return new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(PNG.subarray(0, 8))); sent++; } }), { status: 200 });
    });
    await s.deliver("big one", [{ key: v.keys.big, name: "big.png" }]);
    await until(() => sent > 0);
    expect(urls).toEqual([v.url(v.keys.big)]);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    expect(existsSync(s.quarantine)).toBe(true);

    expect((await call(s.o, "DELETE", `/api/channels/bindings/${s.b.bindingId}`)).status).toBe(204);
    await until(() => signals[0]!.aborted);
    expect(signals[0]!.aborted).toBe(true);
    expect(existsSync(s.quarantine)).toBe(false);
  });
});
