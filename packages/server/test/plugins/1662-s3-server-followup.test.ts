// #1662 slice 3 [automapal-orcie-be]: the server wiring of §7.3 and §9 with a real install (docs/design/d1662-chat-channels.md). A fake
// process stands in for the container.
//   - §9 remove: a reply waiting for a retry (the plugin never registered its channel, so it answers `stopped`) is dropped the moment
//     the plugin is removed, with `dropped revoked` and `channel.revoked … by plugin remove`; it is not left for the 30 s retry.
//   - §7.3: during channel.reply the plugin's fetch sees that binding's own sealed secret (here: a host the slot doesn't allow, so
//     `secret_not_allowed`, which needs both the scope and the value); outside a reply the same fetch is `secret_scope`.
// The execute grant (§8) is tested with channel.deliver in slice 6.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteChannels, sealChannelSecret } from "../../src/adapters/sqlite-channels.js";
import { openServerKey } from "../../src/adapters/server-key.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { ChannelBindingRow, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

// ---- a tiny ustar writer (as in 1601-s2-remove) ----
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
  ports: { channels: [{ id: "groups", label: "Chat groups", secrets: [{ name: "BOT_TOKEN", label: "Bot token", hosts: ["chat.example.com"] }] }] },
  net: ["api.example.com", "chat.example.com"],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);
/** A fetch of a host the slot does not allow, with the binding's token in a header. */
const tokenFetch = { url: "https://api.example.com/send", method: "POST", headers: { authorization: "Bearer {{secret:BOT_TOKEN}}" }, body: "{}" };

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers the channel (unless `channel` is false) and says ready. On channel.reply it fetches with the token, then answers. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly replyFetch: string[] = [];
  constructor(readonly spec: PluginProcessSpec, private readonly channel: boolean) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method !== "string") { this.waiting.get(m.id as number)?.(m); return; }
    if (m.method === "channel.reply") {
      void (async () => {
        const r = await this.call("fetch", tokenFetch);
        this.replyFetch.push(r.error?.data?.code ?? "ok");
        this.send({ jsonrpc: "2.0", id: m.id, result: {} });
      })();
      return;
    }
    this.send({ jsonrpc: "2.0", id: m.id, result: {} });
    if (m.method === "initialize") void (async () => {
      if (this.channel) await this.call("register", { port: "channels", id: "groups" });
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
const closers: Array<() => void> = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const until = async <T>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
  let v = await get();
  for (let i = 0; i < 150 && !ok(v); i++) { await new Promise((r) => setTimeout(r, 20)); v = await get(); }
  return v;
};

/** A server with the plugin installed and running, Ada in a room, and binding B1 of that room on with every likely thread routed. */
const B1 = "b1".padEnd(32, "0"); // the binding id format the owner routes take
async function setup(channel: boolean) {
  const dataDir = tmp("orcie-1662f-"), keyDir = tmp("orcie-1662f-key-"), home = tmp("orcie-1662f-home-");
  const claudeJson = join(home, ".claude.json");
  writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
  const keyPath = join(keyDir, "automapal-orcie", "server.key");
  const providers = createProviderRegistry(); const claude = new FakeProvider("claude"); providers.register(claude);
  const procs: FakePlugin[] = [];
  srv = await startServer({
    port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: keyPath, mcpClaudeJson: claudeJson,
    plugins: { processes: (spec) => { const p = new FakePlugin(spec, channel); procs.push(p); return p; } },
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
  await until(async () => ((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-chat")?.status, (s) => s === "running");

  const ada = (await j(await call(o, "POST", "/api/agents", { name: "Ada", providerId: "claude" }))).id as string;
  const room = (await j(await call(o, "POST", "/api/rooms", { title: "Sales", agentIds: [ada] }))).id as string;
  const ch = openSqliteChannels(dataDir, "default"); closers.push(() => ch.close());
  const row = { bindingId: B1, pluginId: "acme-chat", channelId: "groups", tenant: "T", group: "G", groupLabel: "Sales", conversationId: room, agentId: ada,
    grant: "discuss", senders: "all", state: "on", createdBy: "owner", createdAt: 0, hasHookKey: false } as ChannelBindingRow;
  expect(ch.create(row)).toBe("ok");
  for (let s = 1; s <= 12; s++) ch.addRoute(B1, s, "G", "m1", "m1");
  const key = openServerKey({ path: keyPath, dataDir }).load(true)!;
  ch.setSecret(B1, "BOT_TOKEN", sealChannelSecret(key, B1, "BOT_TOKEN", "xoxb-binding-one"));

  const audits = async (kind: string) => ((await j(await call(o, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  const ask = async (text: string) => {
    claude.script([{ text }]);
    expect((await call(o, "POST", `/api/conversations/${room}/messages`, { text: "@Ada hi", clientMessageId: "c1" })).status).toBeLessThan(300);
    await srv!.idle();
  };
  return { o, plugin, room, audits, ask };
}

describe("#1662 §7.3 and §9 in the running server, with an installed plugin", () => {
  it("removing the plugin drops a reply waiting for its retry at once and revokes the binding", async () => {
    const t = await setup(false);
    await t.ask("sales answer");
    // The plugin has no channel registered: `stopped`, so the reply waits for its first retry (30 s).
    await new Promise((r) => setTimeout(r, 50));
    expect(await t.audits("channel.reply")).toEqual([]);
    expect((await call(t.o, "DELETE", "/api/plugins/acme-chat")).status).toBe(204);
    const dropped = await until(() => t.audits("channel.reply"), (v) => v.length > 0);
    expect(dropped).toEqual([expect.stringMatching(new RegExp(`^acme-chat ${B1} ${t.room} \\d+ dropped revoked$`))]);
    expect(await t.audits("channel.revoked")).toEqual([`acme-chat ${B1} by plugin remove`]);
  });

  it("the owner's revoke route drops a reply waiting for its retry, with one revoke audit [automapal-orcie-be]", async () => {
    const t = await setup(false);
    await t.ask("sales answer");
    await new Promise((r) => setTimeout(r, 50));
    expect(await t.audits("channel.reply")).toEqual([]);
    expect((await call(t.o, "DELETE", `/api/plugins/acme-chat/channels/bindings/${B1}`)).status).toBe(204);
    const dropped = await until(() => t.audits("channel.reply"), (v) => v.length > 0);
    expect(dropped).toEqual([expect.stringMatching(new RegExp(`^acme-chat ${B1} ${t.room} \\d+ dropped revoked$`))]);
    expect((await t.audits("channel.revoked")).length).toBe(1);
    // §9 step 4: one `channel.unbound`, through the host's queue (its audit), for this binding's ref.
    expect(await until(() => t.audits("channel.unbound"), (v) => v.length > 0)).toEqual(["acme-chat ok"]);
  });

  it("a fetch during channel.reply sees that binding's own secret; outside a reply it is secret_scope", async () => {
    const t = await setup(true);
    expect((await t.plugin.call("fetch", tokenFetch)).error?.data?.code).toBe("secret_scope");
    await t.ask("sales answer");
    const ok = await until(() => t.audits("channel.reply"), (v) => v.length > 0);
    expect(ok).toEqual([expect.stringMatching(new RegExp(`^acme-chat ${B1} ${t.room} \\d+ ok$`))]);
    // Not secret_scope (no binding in scope) and not secret_not_set (its sealed value not read): the slot's host check is what refuses.
    expect(t.plugin.replyFetch).toEqual(["secret_not_allowed"]);
  });
});
