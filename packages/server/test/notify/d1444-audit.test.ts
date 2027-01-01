// #1444 acceptance audit [automapal-orcie-be-2]: one test per criterion of the issue, against main as it is. A plain `it` is a
// criterion main meets; an `it.fails` marks a gap, with the reason on the line above it. Criterion 1 has two halves (Google, web
// push), so it is 1a and 1b. Behaviour checks through startServer and the ports; criterion 3 also reads the core packages' source,
// since "no vendor code" is a claim about source.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp } from "../../src/adapters/google-idp.js";
import { googleSigninSource } from "../../src/adapters/signin-source.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { ContainerRuntime, ContainerSpec, CredentialKind, CredentialStore, MemberNotification, NotificationChannel, PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (root) rmSync(root, { recursive: true, force: true }); root = ""; });
type Who = { cookie: string; csrf: string };

/** A sign-in plugin as the plugin host sees one: JSON-RPC over its stdio. */
class FakePlugin implements PluginProcess {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, (p: Record<string, unknown>, fp: FakePlugin) => unknown>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method !== "string") return;
    this.calls.push({ method: m.method, params: m.params as Record<string, unknown> });
    const h = this.handlers[m.method];
    if (!h || m.id === undefined) return;
    void Promise.resolve().then(async () => { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); });
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object) { this.reply({ jsonrpc: "2.0", id: this.next++, method, params }); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* unused */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

const CHANNEL_SECRET = "chan-secret-d1444-5e2b";
/** A test channel as an outside package writes one: its secret lives in its closure. */
function testChannel() {
  const sent: Array<{ personId: string; n: MemberNotification }> = [];
  const ch: NotificationChannel = { id: "test-chat", label: "Test chat", send: async (to, n) => { void `Bearer ${CHANNEL_SECRET}`; sent.push({ personId: to.personId, n }); } };
  return { ch, sent };
}

/** A server with a test sign-in provider (plugin "acme", auto-join as member) and the test channel, and nothing else added. */
async function boot(o: { provider?: boolean; channel?: boolean } = {}) {
  root = mkdtempSync(join(tmpdir(), "orcie-d1444-"));
  const dir = join(root, "data");
  const procs: FakePlugin[] = [];
  const t = testChannel();
  if (o.provider) {
    const s0 = openSqliteSigninSources(dir, "default");
    s0.setJoin("acme--main", { policy: "auto", role: "member" }, true, new Date());
    s0.close();
  }
  const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }] }, net: ["login.acme.example"], secrets: [], people: ["link"] };
  const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };
  const handlers = {
    initialize: (_p: unknown, fp: FakePlugin) => { fp.call("register", { port: "signin", id: "main", label: "Acme" }); fp.call("ready", {}); return {}; },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => ({ sub: "acme-u-1", tenant: "t-1", email: "ann@acme.example", name: "Ann" }),
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"),
    ...(o.channel ? { notificationChannels: [t.ch] } : {}),
    ...(o.provider ? { plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; } } } : {}),
  });
  const s = srv;
  const owner = await ownerSession(s.url, dir, true);
  const call = async (w: Who, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: w.cookie, "x-csrf-token": w.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${s.url}${path}`, { method, headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  /** The whole plugin sign-in: start, the provider's callback, and core's session. */
  const pluginSignIn = async (): Promise<Who & { id: string }> => {
    for (let i = 0; i < 100 && ((await call(owner, "GET", "/api/settings/signin")).body.sources as any[]).find((x) => x.id === "acme--main")?.state !== "ok"; i++) await new Promise((r) => setTimeout(r, 20));
    const start = await get("/plugins/acme/signin/start?entry=main");
    expect(start.status).toBe(302);
    const pre = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(procs.flatMap((p) => p.calls).filter((x) => x.method === "signin.begin").at(-1)!.params.state);
    const back = await get(`/plugins/acme/signin/callback?state=${state}&code=c1`, pre);
    const cookie = back.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => /^sid=./.test(c))!;
    expect(cookie).toBeDefined();
    const me = (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json()) as any;
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  return { owner, call, ctl, pluginSignIn, sent: t.sent };
}

/** Every .ts/.tsx file under the core packages' src, tests and node_modules left out. */
function coreSources(): string[] {
  const repo = join(__dirname, "../../../..");
  const out: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "node_modules") walk(p); } else if (/\.tsx?$/.test(f)) out.push(p); } };
  for (const pkg of ["packages/server/src", "packages/contract/src", "packages/relay/src", "packages/agent/src", "packages/plugin-sdk/src", "apps/web/src"]) walk(join(repo, pkg));
  return out;
}

describe("#1444 acceptance: identity and notification ports", { timeout: 60_000 }, () => {
  it("1a. Google sign-in runs through the SigninSource port: PKCE begin, then a checked token gives the (google, tenant, sub) link", async () => {
    const idp = createFakeIdp({ now: () => new Date() });
    const client = { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-d1444" };
    const src = googleSigninSource(idp, () => client);
    expect(src).toMatchObject({ id: "google", kind: "builtin", label: "Google" });
    const url = src.begin({ state: "st-1", nonce: "n-1", verifier: "v".repeat(43), redirectUri: "https://app.example.com/api/auth/google/callback" });
    expect(new URL(url, "https://x.invalid").searchParams.get("state")).toBe("st-1");
    const { pkceChallenge } = await import("../../src/adapters/google-idp.js") as any;
    const challenge = typeof pkceChallenge === "function" ? pkceChallenge("v".repeat(43)) : undefined;
    const redirectUri = "https://app.example.com/api/auth/google/callback";
    const code = idp.issue({ clientId: client.clientId, redirectUri, challenge: challenge ?? "", nonce: "n-1", sub: "g-42", email: "ann@example.com", verified: true });
    const got = await src.complete({ code, verifier: "v".repeat(43), nonce: "n-1", redirectUri, now: new Date() });
    expect(got?.link).toMatchObject({ source: "google", sub: "g-42" });
    expect(await src.complete({ code, verifier: "v".repeat(43), nonce: "n-1", redirectUri, now: new Date() })).toBeUndefined(); // a code works once
    await expect(googleSigninSource(idp, () => undefined).complete({ code: "x", verifier: "v", nonce: "n", redirectUri, now: new Date() })).resolves.toBeUndefined();
  });

  // Gap: Orcie has no web push at all (no service worker, VAPID keys or push subscriptions in server or web), so there was nothing
  // to move behind NotificationChannel. A default server's channels are only the built-in in-app "inbox".
  it.fails("1b. web push is delivered through the NotificationChannel port: a default server lists a push channel", async () => {
    const w = await boot();
    const ids = ((await w.call(w.owner, "GET", "/api/me/notifications")).body.channels as Array<{ id: string }>).map((c) => c.id);
    expect(ids).toContain("inbox");
    expect(ids.some((id) => /push/.test(id))).toBe(true);
  });

  it("2. a test provider and a test channel, registered through the ports only, work end to end: the provider's person gets the channel's notice", async () => {
    const w = await boot({ provider: true, channel: true });
    const ann = await w.pluginSignIn();
    const people = (await w.call(w.owner, "GET", "/api/people")).body.people as any[];
    expect(people.find((p) => p.id === ann.id)).toMatchObject({ state: "approved", role: "member" });
    const room = (await w.call(w.owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] })).body.id as string;
    expect((await w.call(w.owner, "PUT", `/api/people/${ann.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    const first = await w.call(w.owner, "PATCH", "/api/agents/echo", { org: { managerPerson: ann.id } });
    if (first.status === 409) expect((await w.call(w.owner, "PATCH", "/api/agents/echo", { org: { managerPerson: ann.id }, confirmAgents: (first.body.agents as Array<{ id: string }>).map((a) => a.id) })).status).toBe(200);
    else expect(first.status).toBe(200);
    expect((await w.call(ann, "GET", "/api/me/notifications")).body.channels).toEqual([{ id: "inbox", label: "In Orcie", on: true }, { id: "test-chat", label: "Test chat", on: false }]);
    expect((await w.call(ann, "PUT", "/api/me/notifications/test-chat", { on: true })).status).toBe(200);
    await w.ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: "Pick one", options: ["Red", "Blue"] } }] }] });
    expect((await w.call(w.owner, "POST", "/api/conversations/dm-echo/messages", { text: "ask", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    for (let i = 0; i < 100 && !w.sent.some((x) => x.personId === ann.id); i++) await new Promise((r) => setTimeout(r, 20));
    expect(w.sent.find((x) => x.personId === ann.id)?.n).toMatchObject({ title: expect.stringMatching(/needs your decision/), link: "/needs" });
  });

  it("3. no vendor (Feishu/Lark) code in core: a default server offers none, and the core packages' source names none", async () => {
    const w = await boot();
    const channels = JSON.stringify((await w.call(w.owner, "GET", "/api/me/notifications")).body);
    const sources = JSON.stringify((await w.call(w.owner, "GET", "/api/settings/signin")).body);
    for (const seen of [channels, sources]) expect(seen).not.toMatch(/feishu|lark|飞书|飛書/i);
    const files = coreSources();
    expect(files.length).toBeGreaterThan(100);
    // Code only: comments are stripped first, since one (Sidebar's search note) uses 飞书 as an example search string.
    const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const hits = files.filter((f) => /\b(feishu|lark(suite)?)\b|飞书|飛書/i.test(code(f)));
    expect(hits).toEqual([]);
  });

  it("4. provider and channel secrets stay on the server: an agent container's spec carries only its own token, never them", async () => {
    const cdir = mkdtempSync(join(tmpdir(), "orcie-d1444c-"));
    const store = new Map<string, string>([
      ["provider/claude", "sk-ant-oat01-fake"],
      ["signin/google-client-id", "123-abc.apps.googleusercontent.com"],
      ["signin/google-client-secret", "GOCSPX-d1444-secret"],
      ["connector/acme", "acme-provider-secret"],
    ]);
    const credentials: CredentialStore = {
      put: (k: CredentialKind, n, s) => { store.set(`${k}/${n}`, s); },
      get: (k: CredentialKind, n) => store.get(`${k}/${n}`),
      remove: (k: CredentialKind, n) => store.delete(`${k}/${n}`),
      list: (k: CredentialKind) => [...store.keys()].filter((x) => x.startsWith(`${k}/`)).map((x) => x.slice(k.length + 1)),
    };
    const specs: ContainerSpec[] = [];
    const runtime = { ensure: async (s: ContainerSpec) => { specs.push(s); return { state: "running", hostPort: 41000 }; }, exec: async () => ({ code: 0, stdout: "", stderr: "" }) } as unknown as ContainerRuntime;
    const c = createAgentContainers({ runtime, credentials, dataDir: cdir, image: "orcie-agent:1" });
    c.useProvider(() => "claude");
    await c.ensure("ann");
    expect(specs).toHaveLength(1);
    expect(Object.keys(specs[0]!.env).sort()).toEqual(["AGENT_PORT", "AGENT_TOKEN"]);
    const given = JSON.stringify(specs);
    for (const s of ["GOCSPX-d1444-secret", "acme-provider-secret", "sk-ant-oat01-fake", CHANNEL_SECRET]) expect(given).not.toContain(s);
    rmSync(cdir, { recursive: true, force: true });
    // And the channel's secret is in no reply core gives, and not in what the agent was given (the turns).
    const w = await boot({ channel: true });
    const seen = [
      JSON.stringify((await w.call(w.owner, "GET", "/api/me/notifications")).body),
      JSON.stringify((await w.call(w.owner, "GET", "/api/audit")).body),
      JSON.stringify(await (await w.ctl("GET", "/api/test/turns")).json()),
    ].join("\n");
    expect(seen).not.toContain(CHANNEL_SECRET);
  });
});
