// #1662 slice 2 [automapal-orcie-be-2]: the server wiring of chat channels (docs/design/d1662-chat-channels.md §3, §3.4, §6, §12.2):
// the owner's two-step tenant and binding routes, the room's channel list, the keyed hook route (an unknown, missing or revoked key
// is 404 without waking the plugin), and a delivered line stored as a tainted guest with a per-binding guest id. A fake process
// stands in for the container.
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

// ---- a tiny ustar writer (as in 1601-messages-post-server) ----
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
  ports: { hooks: [{ path: "events" }], channels: [{
    id: "groups", label: "Groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.example.com"] }],
  }] }, net: ["api.example.com"],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers hook "events" and channel "groups" on initialize, says ready, records hook requests, and can call the host. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly hooks: Array<Record<string, unknown>> = [];
  constructor(readonly spec: PluginProcessSpec) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      if (m.method === "hook.request") this.hooks.push(m.params as Record<string, unknown>);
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
const CANARY = "canary-secret-value-5e1d0b";
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

describe("#1662 s2: chat channels through the server", () => {
  it("owner routes need two-step; the hook route gates on the key; a delivered line is a tainted guest; revoke closes both", async () => {
    const dataDir = tmp("orcie-1662srv-"), keyDir = tmp("orcie-1662srv-key-");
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

    const agent = ((await j(await call(o, "GET", "/api/agents"))).agents as any[])[0];
    expect(agent?.id).toEqual(expect.any(String));
    const room = (await j(await call(o, "POST", "/api/rooms", { title: "Support", agentIds: [agent.id] }))).id as string;

    // Without the second step every change is refused.
    const half = await ownerSession(srv.url, dataDir, false);
    expect((await call(half, "PUT", "/api/plugins/acme-chat/channels/tenants", { tenants: ["T1"] })).status).toBe(403);
    const bindBody = { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "#help", conversationId: room, agentId: agent.id, tenant: "T1", group: "G1",
      secrets: { BOT_SECRET: CANARY } };
    expect((await call(half, "POST", "/api/plugins/acme-chat/channels/bindings", bindBody)).status).toBe(403);
    // No tenants yet: no binding.
    expect(await j(await call(o, "POST", "/api/plugins/acme-chat/channels/bindings", bindBody))).toMatchObject({ code: "no_tenants" });
    expect((await call(o, "PUT", "/api/plugins/acme-chat/channels/tenants", { tenants: ["T1"] })).status).toBe(200);
    const made = await call(o, "POST", "/api/plugins/acme-chat/channels/bindings", bindBody);
    expect(made.status).toBe(201);
    const b = (await j(made)).binding;
    expect(b).toMatchObject({ bindingId: expect.stringMatching(/^[0-9a-f]{32}$/), state: "on", hookAddress: expect.stringMatching(/^\/plugins\/acme-chat\/hook\/events\/[A-Za-z0-9_-]{22}$/) });
    const rooms = (await j(await call(o, "GET", `/api/conversations/${room}/channels`))).channels;
    expect(rooms).toEqual([expect.objectContaining({ bindingId: b.bindingId, pluginId: "acme-chat", groupLabel: "#help", state: "on" })]);

    // The hook route: a made-up key, a missing key and a malformed one are 404 and never reach the plugin.
    const body = '{"text":"hi"}';
    const sig = createHmac("sha256", CANARY).update(body).digest("hex");
    const hook = (path: string) => fetch(`${srv!.url}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-sig": sig }, body });
    expect((await hook(`/plugins/acme-chat/hook/events/${"A".repeat(22)}`)).status).toBe(404);
    expect((await hook("/plugins/acme-chat/hook/events")).status).toBe(404);
    expect((await hook("/plugins/acme-chat/hook/events/short")).status).toBe(404);
    expect(plugin.hooks).toEqual([]);
    // The live key reaches the plugin with a request id and the binding's ref, never the key.
    expect((await hook(b.hookAddress)).status).toBe(200);
    await until(() => plugin.hooks.length > 0);
    expect(plugin.hooks).toHaveLength(1);
    expect(plugin.hooks[0]).toMatchObject({ path: "events", requestId: expect.any(String), bindingRef: expect.any(String) });
    expect(JSON.stringify(plugin.hooks[0])).not.toContain(b.hookAddress.split("/").at(-1));

    // A delivered line: stored as a guest, tainted, under a per-binding guest id; the channel is named.
    // The plugin has core check the signature (it never holds the secret), then delivers under that request id.
    const requestId = plugin.hooks[0]!["requestId"] as string;
    const verified = await plugin.call("hook.verify", { requestId, slot: "BOT_SECRET", scheme: { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" } });
    expect(verified.result).toEqual({ ok: true });
    const ev = { channel: "groups", tenant: "T1", group: "G1", event: "e1", message: "m1", sender: { id: "U1", name: "Ann" }, text: "can you help?", mention: false };
    // Without the request id: unverified.
    expect((await plugin.call("channel.deliver", ev)).error?.data?.code).toBe("unverified");
    const got = await plugin.call("channel.deliver", { ...ev, requestId });
    expect(got.result).toMatchObject({ seq: expect.any(Number), thread: expect.any(String) });
    // The same event again is the same line.
    expect((await plugin.call("channel.deliver", { ...ev, requestId })).error?.data?.code).toBe("unverified");
    const msgs = (await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[];
    const lines = msgs.filter((m) => m.text === "can you help?");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ senderRole: "guest", tainted: true, senderName: "Ann (guest · Acme Chat · #help)" });
    expect(lines[0].senderId).toMatch(new RegExp(`^guest:${b.bindingId}:[0-9a-f]{32}$`));
    // A wrong tenant is refused and audited without the vendor id.
    expect((await plugin.call("channel.deliver", { ...ev, tenant: "T9", event: "e2", message: "m2" })).error?.data?.code).toBe("wrong_tenant");
    const view = await j(await call(o, "GET", "/api/plugins/acme-chat/channels"));
    const audit = view.audit as Array<{ kind: string; detail: string }>;
    // §10: a refusal names the tenant and group by hash tag only (t:/g:), never by the vendor's id.
    const refused = audit.filter((l) => l.kind === "channel.refused").map((l) => l.detail);
    expect(refused).toHaveLength(3);
    expect(refused[0]).toMatch(/^acme-chat - wrong_tenant t:[0-9a-f]{8} g:[0-9a-f]{8}$/);
    expect(refused.slice(1)).toEqual([`acme-chat ${b.bindingId} unverified`, `acme-chat ${b.bindingId} unverified`]);
    expect(JSON.stringify(audit)).not.toMatch(/\bT9\b|\bU1\b/);
    // No secret value reached the plugin, the owner's view or the audit (canary).
    expect(JSON.stringify([plugin.hooks, verified, view, audit])).not.toContain(CANARY);

    // Revoke (two-step) closes the hook key and delivery, and the room no longer lists it.
    expect((await call(half, "DELETE", `/api/channels/bindings/${b.bindingId}`)).status).toBe(403);
    expect((await call(o, "DELETE", `/api/channels/bindings/${b.bindingId}`)).status).toBe(204);
    expect((await hook(b.hookAddress)).status).toBe(404);
    expect(plugin.hooks).toHaveLength(1);
    expect((await plugin.call("channel.deliver", { ...ev, event: "e3", message: "m3" })).error?.data?.code).toBe("revoked");
    expect((await j(await call(o, "GET", `/api/conversations/${room}/channels`))).channels).toEqual([]);
  });
});
