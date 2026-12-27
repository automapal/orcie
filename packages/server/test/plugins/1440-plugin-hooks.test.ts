// #1440 slice 4: plugin hooks and sign-in through route-registry.ts (plugin-host.md §4, §10 item 4). [automapal-orcie-be-4]
import { afterEach, describe, expect, it } from "vitest";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { M1_ROUTES } from "@orcie/contract";
import { createRouteRegistry } from "../../src/route-registry.js";
import { createPluginRoutes, checkSigninUrl, PLUGIN_ROUTES, type MountedPlugin, type SignedIn } from "../../src/adapters/plugin-routes.js";

interface Call { method: string; params: Record<string, unknown> }
type Reply = (method: string, params: Record<string, unknown>) => unknown;

function plugin(over: Partial<MountedPlugin> & { reply?: Reply } = {}): MountedPlugin & { calls: Call[] } {
  const calls: Call[] = [];
  const reply: Reply = over.reply ?? ((m) => m === "hook.request" ? { status: 200, body: Buffer.from('{"ok":true}').toString("base64") } : {});
  return {
    id: "acme", enabled: true, net: ["login.acme.example"], people: ["link"],
    ports: { hooks: [{ path: "inbound" }, { path: "small", maxBody: 8 }], signin: [{ id: "main", label: "Acme" }] },
    ...over,
    calls,
    async call(method, params) { calls.push({ method, params: params as Record<string, unknown> }); return reply(method, params as Record<string, unknown>); },
  };
}

let server: Server | undefined;
afterEach(async () => { await new Promise<void>((r) => (server ? server.close(() => r()) : r())); server = undefined; });

async function setup(plugins: MountedPlugin[], o: { signedIn?: SignedIn; timeoutMs?: number; now?: () => number } = {}) {
  const audit: string[] = [];
  const routes = createPluginRoutes({
    registry: createRouteRegistry(),
    plugins: () => plugins,
    audit: { record: (e: { kind: string; detail: string }) => { audit.push(`${e.kind} ${e.detail}`); }, recent: () => [] } as never,
    origin: () => "https://orcie.example",
    signedIn: o.signedIn ?? (async () => ({ ok: true, personRef: "p-1" })),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    ...(o.now ? { now: o.now } : {}),
    clientKey: (req) => String(req.headers["x-client"] ?? "c-1"),
  });
  server = createServer((req, res) => { void routes.handle(req, res).then((done) => { if (!done) { res.writeHead(418); res.end(); } }); });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const port = (server!.address() as AddressInfo).port;
  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: Buffer) =>
    new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
      // Frame every body: Node's client sends a GET body with no Content-Length or chunking, so its bytes would start the next
      // request on the kept-alive socket, and Node 26 then drops the connection ("socket hang up" on the following send).
      const framed = body && !headers["transfer-encoding"] && !headers["content-length"] ? { ...headers, "content-length": String(body.length) } : headers;
      const rq = request({ host: "127.0.0.1", port, method, path, headers: framed }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).toString("utf8") }));
      });
      rq.on("error", reject);
      rq.end(body);
    });
  return { audit, send, routes };
}

const cookieOf = (h: string | string[] | undefined) => ((Array.isArray(h) ? h[0] : h) ?? "").split(";")[0] ?? "";
const stateOf = (calls: Call[]) => calls.find((c) => c.method === "signin.begin")!.params["state"] as string;

describe("#1440 plugin routes in the route registry", () => {
  it("registers next to every core route without a clash, all public (no Orcie session)", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    expect(() => { for (const p of PLUGIN_ROUTES) r.register(p); }).not.toThrow();
    expect(r.lookup("POST", "/plugins/acme/hook/inbound")?.params).toEqual({ id: "acme", path: "inbound" });
    expect(PLUGIN_ROUTES.every((p) => p.access === "public")).toBe(true);
  });

  it("leaves other paths to the server", async () => {
    const { send } = await setup([plugin()]);
    expect((await send("GET", "/api/health")).status).toBe(418);
  });
});

describe("#1440 hooks", () => {
  it("forwards the body as base64 without Orcie's credentials and serves the reply as data", async () => {
    const p = plugin();
    const { send, audit } = await setup([p]);
    const r = await send("POST", "/plugins/acme/hook/inbound?x=1", {
      "content-type": "application/json", cookie: "orcie_session=secret", authorization: "Bearer t", "proxy-authorization": "Basic x",
      "x-forwarded-for": "10.0.0.1", "x-signature": "sig",
    }, Buffer.from('{"event":"push"}'));
    expect(r.status).toBe(200);
    expect(r.body).toBe('{"ok":true}');
    expect(r.headers["content-type"]).toBe("application/json");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(r.headers["cache-control"]).toBe("no-store");
    const c = p.calls[0]!;
    expect(c.method).toBe("hook.request");
    expect(c.params["path"]).toBe("inbound");
    expect(Buffer.from(c.params["body"] as string, "base64").toString()).toBe('{"event":"push"}');
    const h = c.params["headers"] as Record<string, string>;
    expect(h["x-signature"]).toBe("sig");
    for (const k of ["cookie", "authorization", "proxy-authorization", "x-forwarded-for", "host", "connection"]) expect(h[k]).toBeUndefined();
    expect(audit).toEqual(["plugin.hook acme inbound 200"]);
  });

  it("is a 404 with no call for a disabled or unknown plugin, an unmounted path, or a GET", async () => {
    const off = plugin({ id: "off", enabled: false });
    const p = plugin();
    const { send, audit } = await setup([p, off]);
    for (const [m, path] of [["POST", "/plugins/off/hook/inbound"], ["POST", "/plugins/nope/hook/inbound"], ["POST", "/plugins/acme/hook/other"],
      ["GET", "/plugins/acme/hook/inbound"], ["POST", "/plugins/acme/hook/inbound/more"], ["POST", "/plugins/ACME/hook/inbound"], ["POST", "/plugins"]] as const) {
      expect((await send(m, path, {}, Buffer.from("x"))).status, `${m} ${path}`).toBe(404);
    }
    expect(p.calls).toEqual([]);
    expect(off.calls).toEqual([]);
    expect(audit).toEqual([]);
  });

  it("refuses a body over the entry's maxBody with 413, by Content-Length or while streaming", async () => {
    const p = plugin();
    const { send, audit } = await setup([p]);
    expect((await send("POST", "/plugins/acme/hook/small", {}, Buffer.alloc(9))).status).toBe(413);
    expect((await send("POST", "/plugins/acme/hook/small", { "transfer-encoding": "chunked" }, Buffer.alloc(9))).status).toBe(413);
    expect((await send("POST", "/plugins/acme/hook/inbound", {}, Buffer.alloc(64 * 1024 + 1))).status).toBe(413);
    expect((await send("POST", "/plugins/acme/hook/small", {}, Buffer.alloc(8))).status).toBe(200);
    expect(p.calls).toHaveLength(1);
    expect(audit.filter((a) => a.endsWith(" 413"))).toHaveLength(3);
  });

  it("caps a manifest maxBody at 1 MB", async () => {
    const p = plugin({ ports: { hooks: [{ path: "big", maxBody: 50 * 1024 * 1024 }] } });
    const { send } = await setup([p]);
    expect((await send("POST", "/plugins/acme/hook/big", {}, Buffer.alloc(1024 * 1024 + 1))).status).toBe(413);
  });

  it("answers 504 on a timeout and 502 on an error or a bad reply", async () => {
    const replies: Reply[] = [
      () => new Promise(() => undefined),
      () => { throw new Error("boom"); },
      () => ({ status: 302 }),
      () => ({ status: 200.5 }),
      () => ({ status: 700 }),
      () => "nope",
      () => ({ status: 200, body: "not base64!" }),
    ];
    let i = 0;
    const p = plugin({ reply: (m, params) => replies[i]!(m, params) });
    const { send, audit } = await setup([p], { timeoutMs: 50 });
    const got: number[] = [];
    for (; i < replies.length; i++) got.push((await send("POST", "/plugins/acme/hook/inbound", {}, Buffer.from("x"))).status);
    expect(got).toEqual([504, 502, 502, 502, 502, 502, 502]);
    expect(audit[0]).toBe("plugin.hook acme inbound 504");
  });

  it("serves a reply with no body, and a non-JSON body as plain text", async () => {
    let n = 0;
    const p = plugin({ reply: () => (n++ === 0 ? { status: 204 } : { status: 400, body: Buffer.from("<b>x</b>").toString("base64") }) });
    const { send } = await setup([p]);
    expect((await send("POST", "/plugins/acme/hook/inbound")).status).toBe(204);
    const r = await send("POST", "/plugins/acme/hook/inbound");
    expect(r.status).toBe(400);
    expect(r.headers["content-type"]).toMatch(/^text\/plain/);
  });
});

describe("#1440 sign-in through the IdentityProvider port", () => {
  const begin = (url: unknown): Reply => (m) => (m === "signin.begin" ? { url } : { sub: "acme|42", email: "ann@acme.example", name: "Ann" });

  it("checks the begin URL: https on 443, no userinfo, host granted", () => {
    const net = ["login.acme.example"];
    expect(checkSigninUrl("https://login.acme.example/auth?x=1", net)).toBeUndefined();
    expect(checkSigninUrl("https://login.acme.example:443/auth", net)).toBeUndefined();
    expect(checkSigninUrl("http://login.acme.example/auth", net)).toBe("not_https");
    expect(checkSigninUrl("https://login.acme.example:8443/auth", net)).toBe("bad_port");
    expect(checkSigninUrl("https://u:p@login.acme.example/auth", net)).toBe("userinfo");
    expect(checkSigninUrl("https://evil.example/auth", net)).toBe("host_not_granted");
    expect(checkSigninUrl("javascript:alert(1)", net)).toBe("not_https");
    expect(checkSigninUrl("not a url", net)).toBe("bad_url");
    expect(checkSigninUrl(42, net)).toBe("bad_url");
  });

  it("start redirects to the plugin's URL with a one-use state and an HttpOnly browser cookie", async () => {
    const p = plugin({ reply: begin("https://login.acme.example/auth") });
    const { send } = await setup([p]);
    const r = await send("GET", "/plugins/acme/signin/start");
    expect(r.status).toBe(302);
    expect(r.headers["location"]).toBe("https://login.acme.example/auth");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    const set = String(r.headers["set-cookie"]);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Path=\/plugins\/acme\/signin\//);
    const c = p.calls[0]!;
    expect(c.params["redirect"]).toBe("https://orcie.example/plugins/acme/signin/callback");
    expect(c.params["state"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(set).not.toContain(c.params["state"] as string);
  });

  it("refuses a bad begin URL and audits the code", async () => {
    for (const [url, code] of [["http://login.acme.example/a", "not_https"], ["https://evil.example/a", "host_not_granted"],
      ["https://login.acme.example:8443/a", "bad_port"], ["https://u@login.acme.example/a", "userinfo"]] as const) {
      const { send, audit } = await setup([plugin({ reply: begin(url) })]);
      const r = await send("GET", "/plugins/acme/signin/start");
      expect(r.headers["location"]).toBe("/?signin=failed");
      expect(audit).toEqual([`plugin.signin acme refused ${code}`]);
      await new Promise<void>((res) => server!.close(() => res()));
      server = undefined;
    }
  });

  it("refuses without the people link grant, and never calls the plugin", async () => {
    const p = plugin({ people: [], reply: begin("https://login.acme.example/a") });
    const { send, audit, routes } = await setup([p]);
    expect((await send("GET", "/plugins/acme/signin/start")).headers["location"]).toBe("/?signin=failed");
    expect(p.calls).toEqual([]);
    expect(audit).toEqual(["plugin.signin acme refused people_not_granted"]);
    expect(routes.signinButtons()).toEqual([]);
  });

  it("completes: the identity reaches core, the plugin is told the person, and the audit has no sub or email", async () => {
    const p = plugin({ reply: begin("https://login.acme.example/a") });
    const seen: unknown[] = [];
    const { send, audit, routes } = await setup([p], { signedIn: async (a) => { seen.push(a.identity); return { ok: true, personRef: "p-7" }; } });
    expect(routes.signinButtons()).toEqual([{ pluginId: "acme", id: "main", label: "Acme", href: "/plugins/acme/signin/start?entry=main" }]);
    const s = await send("GET", "/plugins/acme/signin/start");
    const state = stateOf(p.calls);
    const r = await send("GET", `/plugins/acme/signin/callback?code=abc&state=${state}`, { cookie: cookieOf(s.headers["set-cookie"]) });
    expect(r.status).toBe(302);
    expect(r.headers["location"]).toBe("/");
    expect(seen).toEqual([{ sub: "acme|42", email: "ann@acme.example", name: "Ann" }]);
    const complete = p.calls.find((c) => c.method === "signin.complete")!;
    expect(complete.params["query"]).toBe(`code=abc&state=${state}`);
    await new Promise((res) => setImmediate(res));
    // #1440 follow-up from 1511: the plugin gets the sub it returned with the person, so it can tell concurrent sign-ins apart.
    expect(p.calls.find((c) => c.method === "signin.linked")?.params).toEqual({ id: "main", sub: "acme|42", personRef: "p-7" });
    expect(audit).toEqual(["plugin.signin acme ok"]);
    expect(audit.join(" ")).not.toMatch(/acme\|42|ann@|Ann/);
  });

  it("refuses a missing, reused, other-browser, other-plugin or expired state before the plugin is called", async () => {
    let t = 1_000_000;
    const p = plugin({ reply: begin("https://login.acme.example/a") });
    const q = plugin({ id: "other", reply: begin("https://login.acme.example/a") });
    const { send, audit } = await setup([p, q], { now: () => t });
    const completes = () => [...p.calls, ...q.calls].filter((c) => c.method === "signin.complete").length;
    const s = await send("GET", "/plugins/acme/signin/start");
    const cookie = cookieOf(s.headers["set-cookie"]);
    const state = stateOf(p.calls);

    expect((await send("GET", "/plugins/acme/signin/callback?state=nope", { cookie })).headers["location"]).toBe("/?signin=failed");
    expect((await send("GET", `/plugins/acme/signin/callback?state=${state}`, { cookie: "orcie_plugin_signin=wrong" })).headers["location"]).toBe("/?signin=failed");
    // the wrong-cookie attempt spent it: the right browser cannot reuse it either
    expect((await send("GET", `/plugins/acme/signin/callback?state=${state}`, { cookie })).headers["location"]).toBe("/?signin=failed");

    const s2 = await send("GET", "/plugins/acme/signin/start");
    const state2 = stateOf(p.calls.filter((c) => c.method === "signin.begin").slice(-1));
    expect((await send("GET", `/plugins/other/signin/callback?state=${state2}`, { cookie: cookieOf(s2.headers["set-cookie"]) })).headers["location"]).toBe("/?signin=failed");

    await send("GET", "/plugins/acme/signin/start");
    const state3 = stateOf(p.calls.filter((c) => c.method === "signin.begin").slice(-1));
    t += 10 * 60_000 + 1;
    expect((await send("GET", `/plugins/acme/signin/callback?state=${state3}`, { cookie })).headers["location"]).toBe("/?signin=failed");

    expect(completes()).toBe(0);
    expect(audit.filter((a) => a.endsWith("refused bad_state"))).toHaveLength(5);
  });

  it("refuses a bad identity from the plugin, and core's refusal, without a session", async () => {
    for (const bad of [{}, { sub: "" }, { sub: "a\nb" }, { sub: "x".repeat(256) }, { sub: "s", email: "no-at" }, { sub: "s", name: 5 }]) {
      const p = plugin({ reply: (m) => (m === "signin.begin" ? { url: "https://login.acme.example/a" } : bad) });
      let core = 0;
      const { send, audit } = await setup([p], { signedIn: async () => { core++; return { ok: true }; } });
      const s = await send("GET", "/plugins/acme/signin/start");
      const r = await send("GET", `/plugins/acme/signin/callback?state=${stateOf(p.calls)}`, { cookie: cookieOf(s.headers["set-cookie"]) });
      expect(r.headers["location"], JSON.stringify(bad)).toBe("/?signin=failed");
      expect(core).toBe(0);
      expect(audit).toEqual(["plugin.signin acme refused bad_identity"]);
      await new Promise<void>((res) => server!.close(() => res()));
      server = undefined;
    }
    const p = plugin({ reply: begin("https://login.acme.example/a") });
    const { send, audit } = await setup([p], { signedIn: async () => ({ ok: false, code: "second_factor" }) });
    const s = await send("GET", "/plugins/acme/signin/start");
    const r = await send("GET", `/plugins/acme/signin/callback?state=${stateOf(p.calls)}`, { cookie: cookieOf(s.headers["set-cookie"]) });
    expect(r.headers["location"]).toBe("/?signin=failed");
    expect(audit).toEqual(["plugin.signin acme refused second_factor"]);
    expect(p.calls.some((c) => c.method === "signin.linked")).toBe(false);
  });

  it("keeps core's session cookie next to the clear, on success and on core's refusal", async () => {
    for (const ok of [true, false]) {
      const p = plugin({ reply: begin("https://login.acme.example/a") });
      const { send } = await setup([p], {
        signedIn: async ({ res }) => { res.setHeader("Set-Cookie", "orcie_sid=abc; Path=/; HttpOnly"); return ok ? { ok: true, personRef: "p-1" } : { ok: false, code: "second_factor" }; },
      });
      const s = await send("GET", "/plugins/acme/signin/start");
      const r = await send("GET", `/plugins/acme/signin/callback?state=${stateOf(p.calls)}`, { cookie: cookieOf(s.headers["set-cookie"]) });
      expect(r.headers["location"]).toBe(ok ? "/" : "/?signin=failed");
      const set = r.headers["set-cookie"] as string[];
      expect(set.map((c) => c.split(";")[0])).toEqual(["orcie_sid=abc", "orcie_plugin_signin="]);
      expect(set[1]).toMatch(/Max-Age=0/);
      await new Promise<void>((res) => server!.close(() => res()));
      server = undefined;
    }
  });

  it("a flood of starts from one client only displaces its own oldest, and never makes sign-in busy", async () => {
    const p = plugin({ reply: begin("https://login.acme.example/a") });
    const { send, audit } = await setup([p]);
    const started = async (client: string) => {
      const s = await send("GET", "/plugins/acme/signin/start", { "x-client": client });
      return { cookie: cookieOf(s.headers["set-cookie"]), state: stateOf(p.calls.filter((c) => c.method === "signin.begin").slice(-1)) };
    };
    const victim = await started("victim");
    const flood = [];
    for (let i = 0; i < 12; i++) flood.push(await started("attacker"));
    const back = (f: { cookie: string; state: string }) => send("GET", `/plugins/acme/signin/callback?state=${f.state}`, { cookie: f.cookie });
    expect((await back(victim)).headers["location"]).toBe("/");
    expect((await back(flood[0]!)).headers["location"]).toBe("/?signin=failed");
    expect((await back(flood[11]!)).headers["location"]).toBe("/");
    // many clients: past the global cap the oldest overall gives way, a new sign-in still starts and completes
    for (let i = 0; i < 1001; i++) await send("GET", "/plugins/acme/signin/start", { "x-client": `c${i}` });
    expect((await back(await started("late"))).headers["location"]).toBe("/");
    expect(audit.some((a) => a.includes("busy"))).toBe(false);
  });

  it("a disabled plugin's sign-in is a 404", async () => {
    const p = plugin({ enabled: false, reply: begin("https://login.acme.example/a") });
    const { send } = await setup([p]);
    expect((await send("GET", "/plugins/acme/signin/start")).status).toBe(404);
    expect((await send("GET", "/plugins/acme/signin/callback?state=x")).status).toBe(404);
    expect(p.calls).toEqual([]);
  });
});
