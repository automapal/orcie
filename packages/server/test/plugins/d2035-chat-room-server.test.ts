// #2035 §15 [automapal-orcie-be]: the chat-room wiring in the running server (lead #9246 a). A fake process stands in for the container.
//   - pair: the group's room is made with the ticked agents, in order, and the first is the default;
//   - a failed pair (the group is already bound) drops the room it made;
//   - "@<connected agent>" wakes nobody: a connected agent is not wakeable in a chat room;
//   - the default agent leaving the room hands the default to the earliest-added one left.
//   - a roster line ("@<unknown name>") wakes no agent: no provider turn starts, and the roster reply is sent (lead #9278 nit);
//     a plain line wakes the default (the control that proves the turn would have been seen).
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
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
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { hooks: [{ path: "events" }], channels: [{ id: "groups", label: "Groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.example.com"] }] }] },
  net: ["api.example.com"],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers the hook and the channel, records hook requests and answers everything with {}. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly hooks: Array<Record<string, unknown>> = [];
  constructor(readonly spec: PluginProcessSpec) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method !== "string") { this.waiting.get(m.id as number)?.(m); return; }
    if (m.method === "hook.request") this.hooks.push(m.params as Record<string, unknown>);
    this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "hook.request" ? { status: 200 } : {} });
    if (m.method === "initialize") void (async () => {
      await this.call("register", { port: "hooks", path: "events" });
      await this.call("register", { port: "channels", id: "groups" });
      await this.call("ready", {});
    })();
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
const until = async (f: () => boolean | Promise<boolean>) => { for (let i = 0; i < 150 && !(await f()); i++) await new Promise((r) => setTimeout(r, 20)); };
const SECRET = "bot-secret-for-2035";

describe("#2035 §15 a chat-room binding in the running server", () => {
  it("pair makes the room; a failed pair drops its room; @connected wakes nobody; the default leaving hands over", async () => {
    const dataDir = tmp("orcie-2035srv-"), keyDir = tmp("orcie-2035srv-key-"), home = tmp("orcie-2035srv-home-");
    const claudeJson = join(home, ".claude.json");
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
    const fake = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(fake);
    const procs: FakePlugin[] = [];
    srv = await startServer({
      port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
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
    await until(async () => ((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-chat")?.status === "running");
    const audits = async (kind: string) => ((await j(await call(o, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
    const rooms = async () => ((await j(await call(o, "GET", "/api/conversations"))).conversations as any[]).filter((c) => c.kind === "room").map((c) => c.id as string);

    const ada = (await j(await call(o, "POST", "/api/agents", { name: "Ada", providerId: "claude" }))).id as string;
    const bob = (await j(await call(o, "POST", "/api/agents", { name: "Bob", providerId: "claude" }))).id as string;
    const cr = await call(o, "POST", "/api/connectors", { name: "Cara", service: "Example", url: "https://agent.example.com/x", consent: true });
    expect(cr.status).toBe(201);
    const cara = (await j(cr)).agent.id as string;
    expect((await call(o, "PUT", "/api/plugins/acme-chat/channels/tenants", { tenants: ["T1"] })).status).toBe(200);
    const bind = async () => {
      const r = await call(o, "POST", "/api/plugins/acme-chat/channels/bindings", { channelId: "groups", grant: "discuss", senders: "all",
        groupLabel: "Support", agentIds: [ada, cara, bob], secrets: { BOT_SECRET: SECRET } });
      expect(r.status).toBe(201);
      const v = await j(r);
      return { bindingId: v.binding.bindingId as string, hookAddress: v.binding.hookAddress as string, code: v.code as string };
    };
    const binding = async (bid: string) => ((await j(await call(o, "GET", "/api/plugins/acme-chat/channels"))).bindings as any[]).find((x) => x.bindingId === bid);

    // Pair: the room is made with the ticked agents, in order; Ada (the first) is the default.
    const b = await bind();
    const before = await rooms();
    expect((await plugin.call("channel.pair", { channel: "groups", code: b.code, tenant: "T1", group: "G1" })).result).toMatchObject({ bindingRef: expect.any(String) });
    const made = (await rooms()).filter((x) => !before.includes(x));
    expect(made).toHaveLength(1);
    const room = made[0]!;
    expect((await j(await call(o, "GET", `/api/conversations/${room}`))).memberIds).toEqual([ada, cara, bob]);
    expect(await audits("channel.paired")).toEqual([expect.stringMatching(new RegExp(`^acme-chat ${b.bindingId} ${room} room discuss t:\\w+ g:\\w+$`))]);
    expect(await binding(b.bindingId)).toMatchObject({ conversationId: room, agentId: ada, state: "on" });

    // A second room binding paired to the same group is group_bound, and the room it made is dropped again.
    const b2 = await bind();
    expect((await plugin.call("channel.pair", { channel: "groups", code: b2.code, tenant: "T1", group: "G1" })).error?.data?.code).toBe("group_bound");
    expect(await rooms()).toEqual([...before, room]);
    expect((await binding(b2.bindingId))?.conversationId).toBeUndefined();

    // A signed hook request, verified, then delivered as one guest line.
    let n = 0;
    const deliver = async (text: string) => {
      n++;
      const body = JSON.stringify({ text });
      const sig = createHmac("sha256", SECRET).update(body).digest("hex");
      expect((await fetch(`${srv!.url}${b.hookAddress}`, { method: "POST", headers: { "content-type": "application/json", "x-sig": sig }, body })).status).toBe(200);
      await until(() => plugin.hooks.length >= n);
      const requestId = plugin.hooks[n - 1]!["requestId"] as string;
      expect((await plugin.call("hook.verify", { requestId, slot: "BOT_SECRET", scheme: { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" } })).result).toEqual({ ok: true });
      const got = await plugin.call("channel.deliver", { requestId, channel: "groups", tenant: "T1", group: "G1", event: `e${n}`, message: `m${n}`,
        sender: { id: "U1", name: "Sam" }, text, mention: false });
      expect(got.result).toMatchObject({ seq: expect.any(Number) });
      return got.result!.seq as number;
    };
    const settle = () => new Promise((r) => setTimeout(r, 300));

    // "@Cara hi": Cara is a connected agent, so nobody is woken.
    const s1 = await deliver("@Cara hi");
    expect(await audits("channel.delivered")).toEqual([`acme-chat ${b.bindingId} ${room} ${s1} none`]);

    // "@Zed hi": no such agent, the roster case: the roster reply goes out and no agent turn starts.
    const s2 = await deliver("@Zed hi");
    expect((await audits("channel.delivered"))[0]).toBe(`acme-chat ${b.bindingId} ${room} ${s2} none`);
    //   (audits are newest first; "@Cara hi" above was a roster case too)
    await until(async () => (await audits("channel.reply")).some((d) => d.endsWith(` ${s2} roster`)));
    expect((await audits("channel.reply")).filter((d) => d.endsWith(" roster"))).toEqual([`acme-chat ${b.bindingId} ${room} ${s2} roster`, `acme-chat ${b.bindingId} ${room} ${s1} roster`]);
    await settle();
    expect(fake.turns).toEqual([]);

    // Control: a plain line wakes the default (Ada), so a woken turn would have been seen above.
    await deliver("hello there");
    await until(() => fake.turns.length > 0);
    expect(fake.turns.map((t) => t.agentId)).toEqual([ada]);

    // Ada leaves: the default goes to the earliest-added one left (Cara), by core.
    expect((await call(o, "DELETE", `/api/rooms/${room}/members/${ada}`)).status).toBeLessThan(300);
    expect((await audits("channel.binding")).filter((d) => d.includes(" default "))).toEqual([`acme-chat ${b.bindingId} default ${cara}`]);
    expect(await binding(b.bindingId)).toMatchObject({ conversationId: room, agentId: cara, state: "on" });
  });
});
