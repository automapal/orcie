// #1601 slice 2 [automapal-orcie-be-2]: the server wiring of a plugin's `messages.post` (docs/design/plugin-agent-ports.md §3):
// the owner's PUT …/messages/:entry/target route (two-step, rooms only), a real post stored tainted and marked viaPlugin, and a
// deleted room dropping the targets in it. A fake process stands in for the container.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

// ---- a tiny ustar writer (as in 1440-s6) ----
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
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { messages: [{ id: "alerts", label: "Alerts", as: ["self"] }] }, net: [],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers messages "alerts" on initialize, says ready, and can call the host. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  constructor(readonly spec: PluginProcessSpec) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      this.send({ jsonrpc: "2.0", id: m.id, result: {} });
      if (m.method === "initialize") void (async () => { await this.call("register", { port: "messages", id: "alerts" }); await this.call("ready", {}); })();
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

describe("#1601 slice 2: messages.post through the server", () => {
  it("the owner sets a room as the target with two-step; the plugin's post is stored tainted, viaPlugin; deleting the room drops the target", async () => {
    const dataDir = tmp("orcie-1601srv-"), keyDir = tmp("orcie-1601srv-key-");
    const procs: FakePlugin[] = [];
    srv = await startServer({
      port: 0, dataDir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
      plugins: { processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; } },
    });
    const o = await ownerSession(srv.url, dataDir, true);
    const bytes = pkg();
    const { privateKey } = generateKeyPairSync("ed25519");
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect([200, 201]).toContain(up.status);
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: (await j(up)).pendingId })).status).toBe(200);
    const plugin = procs.at(-1)!;
    expect((await plugin.call("messages.post", { entry: "alerts", text: "hi" })).error?.data?.code).toBe("no_target");

    const room = (await j(await call(o, "POST", "/api/rooms", { title: "Builds", agentIds: [] }))).id as string;
    const dm = ((await j(await call(o, "GET", "/api/agents"))).agents as any[]).find((a) => typeof a.dmId === "string")?.dmId as string;
    expect(dm).toEqual(expect.any(String));
    const put = (entry: string, body: unknown, who: Who = o) => call(who, "PUT", `/api/plugins/acme-chat/messages/${entry}/target`, body);
    // Without the second step: refused, nothing set.
    const half = await ownerSession(srv.url, dataDir, false);
    expect((await put("alerts", { target: { conversationId: room } }, half)).status).toBe(403);
    // Not a room: a DM, a made-up id; an entry not granted is 404; as-member that wasn't requested.
    expect(await j(await put("alerts", { target: { conversationId: dm } }))).toMatchObject({ code: "bad_target" });
    expect(await j(await put("alerts", { target: { conversationId: "c-nope" } }))).toMatchObject({ code: "bad_target" });
    expect((await put("made-up", { target: { conversationId: room } })).status).toBe(404);
    expect(await j(await put("alerts", { target: { conversationId: room }, asMember: true }))).toMatchObject({ code: "grant_not_requested" });
    const ok = await put("alerts", { target: { conversationId: room } });
    expect(ok.status).toBe(200);
    expect((await j(ok)).targets).toEqual([{ entry: "alerts", conversationId: room, asMember: false }]);
    const audit = (await j(await call(o, "GET", "/api/plugins/acme-chat/audit"))).lines as Array<{ kind: string; detail: string }>;
    expect(audit.filter((l) => l.kind === "plugin.target").map((l) => l.detail)).toEqual([expect.stringMatching(new RegExp(`^acme-chat alerts ${room} by `))]);

    const r = await plugin.call("messages.post", { entry: "alerts", text: "build green" });
    expect(r.result).toMatchObject({ seq: expect.any(Number), thread: expect.any(String) });
    const msgs = (await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[];
    expect(msgs.at(-1)).toMatchObject({ text: "build green", senderName: "Acme Chat", senderRole: "member", tainted: true, viaPlugin: "acme-chat", viaPluginName: "Acme Chat" });
    expect(msgs.at(-1).senderId).toMatch(/^plugin:acme-chat:/);

    // An archived room is no target; archive then delete drops the target.
    expect((await call(o, "PATCH", `/api/rooms/${room}`, { archived: true })).status).toBe(200);
    expect((await plugin.call("messages.post", { entry: "alerts", text: "x" })).error?.data?.code).toBe("no_target");
    expect(await j(await put("alerts", { target: { conversationId: room } }))).toMatchObject({ code: "bad_target" });
    expect([200, 204]).toContain((await call(o, "DELETE", `/api/rooms/${room}`)).status);
    expect((((await j(await call(o, "GET", "/api/plugins"))).plugins as any[])[0].targets ?? [])).toEqual([]);
  });
});
