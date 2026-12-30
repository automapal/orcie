// #1795 slice (c) [automapal-orcie-be-4]: the server wiring of `oauth.token` (docs/design/d1662-chat-channels.md §14.1, §14.3) with a real
// install and a fake process. The token URL resolves to loopback, so every mint is token_unreachable: that answer needs the manifest's
// oauth, the granted key slot and its stored value, so it proves the wiring end to end without a network.
//   - before a value is set: no_secret; a value that isn't a key: 400 bad_key, nothing stored;
//   - a key: 200, then token_unreachable, audited `plugin.oauth acme-oauth - SA_KEY chat.bot token_unreachable`;
//   - the key's text never reaches the audit or the Settings list.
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
  id: "acme-oauth", name: "Acme OAuth", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "chat", label: "Chat" }], hooks: [{ path: "app" }] }, net: ["api.example.com"], oauth: { tokenUrl: "https://login.example.com/token", scopes: ["chat.bot"] },
  secrets: [{ name: "SA_KEY", label: "Service key", key: "rs256" }, { name: "SPARE_KEY", label: "Spare key", key: "rs256" }],
};
const pkg = (m: Record<string, unknown> = manifest) => tar([["orcie-plugin.json", JSON.stringify(m)], ["dist/", null], ["dist/main.js", `// ${String(m.version)}\n`]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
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
    if (m.method === "initialize") void (async () => { await this.call("register", { port: "hooks", path: "app" }); await this.call("ready", {}); })();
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
afterEach(async () => {
  await srv?.stop(); srv = undefined;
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

const CANARY = "kid-canary-91c2";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });

async function setup() {
  const dataDir = tmp("orcie-1795s-"), keyDir = tmp("orcie-1795s-key-"), home = tmp("orcie-1795s-home-");
  const claudeJson = join(home, ".claude.json");
  writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  const procs: FakePlugin[] = [];
  const asked: string[] = [];
  srv = await startServer({
    port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
    plugins: { processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; }, resolve: async (h: string) => { asked.push(h); return ["127.0.0.1"]; } },
  });
  const o = await ownerSession(srv.url, dataDir, true);
  const { privateKey } = generateKeyPairSync("ed25519");
  const upload = async (m: Record<string, unknown>): Promise<string> => {
    const bytes = pkg(m);
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-oauth", version: String(m.version), bytes, privateKey })))]), "plugin.sig");
    const up = await fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    if (up.status >= 300) throw new Error(`upload ${up.status} ${await up.text()}`);
    return (await j(up)).pendingId as string;
  };
  const row = async () => ((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-oauth");
  const ap = await call(o, "POST", "/api/plugins/acme-oauth/approve", { pendingId: await upload(manifest), grants: { secrets: ["SA_KEY"] } });
  expect(ap.status).toBe(200);
  expect(await until(async () => (await row())?.state, (s) => s === "running")).toBe("running");
  const audits = async () => ((await j(await call(o, "GET", "/api/audit?kind=plugin."))).entries as Array<{ kind: string; detail: string }>);
  return { o, plugin: procs.at(-1)!, audits, asked, upload, row };
}
const answer = (m: Msg) => (m.result as { error?: { code?: string } } | undefined)?.error?.code ?? m.error?.data?.code ?? "ok";

describe("#1795 §14.3 oauth.token through the server", () => {
  it("no_secret before a value, bad_key at save, then a real mint attempt with the stored key, audited without the key", async () => {
    const { o, plugin, audits, asked } = await setup();
    const ask = () => plugin.call("oauth.token", { slot: "SA_KEY", scope: "chat.bot" });
    expect(answer(await ask())).toBe("no_secret");
    expect(answer(await plugin.call("oauth.token", { slot: "SA_KEY", scope: "admin" }))).toBe("bad_scope");
    // A key slot the owner didn't grant is not the plugin's to mint with.
    expect(answer(await plugin.call("oauth.token", { slot: "SPARE_KEY", scope: "chat.bot" }))).toBe("secret_scope");

    const bad = await call(o, "PUT", "/api/plugins/acme-oauth/secrets/SA_KEY", { value: JSON.stringify({ clientId: "c", privateKey: CANARY }) });
    expect(bad.status).toBe(400);
    expect((await j(bad)).code).toBe("bad_key");
    expect(answer(await ask())).toBe("no_secret");

    const good = await call(o, "PUT", "/api/plugins/acme-oauth/secrets/SA_KEY", { value: JSON.stringify({ clientId: "bot@example", privateKey: rsa.privateKey, keyId: CANARY }) });
    expect(good.status).toBe(200);
    // Loopback is refused before anything is sent: reaching this code needs the manifest's oauth, the grant and the stored key.
    expect(answer(await ask())).toBe("token_unreachable");
    expect(asked).toEqual(["login.example.com"]);

    const lines = (await audits()).filter((e) => e.kind === "plugin.oauth").map((e) => e.detail);
    expect(lines).toContain("acme-oauth - SA_KEY chat.bot token_unreachable");
    expect(lines).toContain("acme-oauth - SA_KEY chat.bot no_secret");
    const everything = JSON.stringify([await audits(), await j(await call(o, "GET", "/api/plugins"))]);
    expect(everything).not.toContain(CANARY);
    expect(everything).not.toContain("PRIVATE KEY");
    const slot = ((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-oauth")
      ?.slots?.find((s: { name: string }) => s.name === "SA_KEY");
    expect(slot).toMatchObject({ name: "SA_KEY", key: "rs256", set: true });
  });

  // #1795 §14.1 [automapal-orcie-be-4] (lead #8080): `oauth` is no grant, so only isHeld's own oauth comparison holds these updates.
  it("an update with a changed or dropped oauth is held for the owner; the same oauth is not", async () => {
    const { upload, row, audits } = await setup();
    // Within the approved grants: SPARE_KEY was not granted, so the updates leave it out.
    const base = { ...manifest, secrets: [manifest.secrets[0]] };
    await upload({ ...base, version: "1.0.1" });
    expect((await row()).held).toBeUndefined();
    await upload({ ...base, version: "1.0.2", oauth: { ...manifest.oauth, scopes: ["chat.bot", "chat.admin"] } });
    expect((await row()).held).toMatchObject({ version: "1.0.2" });
    await upload({ ...base, version: "1.0.3", oauth: { ...manifest.oauth, tokenUrl: "https://other.example.com/token" } });
    expect((await row()).held).toMatchObject({ version: "1.0.3" });
    // A key slot needs `oauth`, so the version without it leaves SA_KEY out too: fewer grants, held only for the oauth.
    const { oauth: _dropped, ...noOauth } = base;
    await upload({ ...noOauth, secrets: [], version: "1.0.4" });
    expect((await row()).held).toMatchObject({ version: "1.0.4" });
    const updated = (await audits()).filter((e) => e.kind === "plugin.updated").map((e) => e.detail);
    for (const v of ["1.0.2", "1.0.3", "1.0.4"]) expect(updated.some((d) => d.startsWith(`acme-oauth ${v} `) && d.includes(" held"))).toBe(true);
  });

  // #1795 §14.1 [automapal-orcie-be-4] (lead #8087): plugin-host hands the channels port the install's key slots; without that, a
  // hook signed with the granted key slot's text would verify. Through the real hook route, so the wiring is what's tested.
  it("a hook signed with a granted rs256 slot's text is secret_scope at hook.verify", async () => {
    const { o, plugin } = await setup();
    const key = JSON.stringify({ clientId: "bot@example", privateKey: rsa.privateKey });
    expect((await call(o, "PUT", "/api/plugins/acme-oauth/secrets/SA_KEY", { value: key })).status).toBe(200);
    const body = '{"ping":1}';
    const sig = createHmac("sha256", key).update(body).digest("hex");
    const res = await fetch(`${srv!.url}/plugins/acme-oauth/hook/app`, { method: "POST", headers: { "content-type": "application/json", "x-sig": sig }, body });
    expect(res.status).toBe(200);
    expect(plugin.hooks).toHaveLength(1);
    const requestId = plugin.hooks[0]!["requestId"];
    expect(requestId).toEqual(expect.any(String));
    const got = await plugin.call("hook.verify", { requestId, slot: "SA_KEY", scheme: { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" } });
    expect(got.result).toEqual({ ok: false, code: "secret_scope" });
  });
});

// [automapal-orcie-be-4]
