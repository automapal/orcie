// #644 audit (Q63, "the cloud page when an Orcie can't be reached"): the page tells a never-linked Orcie from one that was linked
// and is offline now (with when it was last seen), and both from one whose cloud access is turned off; and it gives the owner the
// two steps to connect, in words the app and the CLI really use. Checked end to end on loopback: the real relay, the real
// tunnel client, and the real createLookups against a stand-in cloud that answers GET /api/v1/names/<name> as cloud-connect.md
// says (tunnel_seen: epoch seconds, or null). A criterion that holds is a plain `it`; a gap is an `it.fails` with the reason.
// Author: [automapal-orcie-fe-4]
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TrafficCap } from "../src/cap.js";
import { openTunnel } from "../src/client.js";
import { createLookups } from "../src/lookup.js";
import { rawOf } from "../src/proof.js";
import { createRelay, type Relay } from "../src/relay.js";

const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = `relay.${DOMAIN}`;
const ROOT = join(import.meta.dirname, "..", "..", "..");
const kp = () => generateKeyPairSync("ed25519");
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const until = async (f: () => boolean, ms = 3000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } };
const utf8 = (b: string) => Buffer.from(b, "latin1").toString("utf8");
const json = (f: string) => JSON.parse(readFileSync(join(ROOT, f), "utf8")) as Record<string, string>;
/** The page's words as a visitor reads them: tags dropped, entities undone. */
const words = (html: string) => utf8(html).replace(/<\/?code>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/\s+/g, " ");

interface Ctx { relay: Relay; port: number; inst: Server; instPort: number; dir: string; key: ReturnType<typeof kp>; closers: (() => void)[];
  /** The cloud's record: undefined = not claimed (404); tunnelSeen = the cloud's tunnel_seen (epoch s) or null. */
  cloud: Map<string, { tunnelSeen: number | null }>; asked: number; enabled: boolean }
let c: Ctx;

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "d644-"));
  const ctx = { dir, key: kp(), closers: [], cloud: new Map(), asked: 0, enabled: true } as unknown as Ctx;
  const answer = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const lookups = createLookups({ cloud: "https://cloud.invalid", key: kp().privateKey, fetch: (async (url: string) => {
    ctx.asked++;
    const name = decodeURIComponent(String(url).split("/api/v1/names/")[1] ?? "");
    const r = ctx.cloud.get(name);
    return r ? answer({ name, instance_id: "inst_1", public_key: rawOf(ctx.key.publicKey), revoked: false, tunnel_seen: r.tunnelSeen }) : answer({ error: "not_found" }, 404);
  }) as unknown as typeof fetch });
  const cap = new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined, cfg: { globalBytes: 900e6, perNameBytes: 300e6, unauthNameBytes: 50e6, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024 } });
  const relay = createRelay({ tunnelHost: TUNNEL_HOST, lookups, cap, domain: DOMAIN, log: () => undefined, recheckMs: 60_000, preSessionWaitMs: 300 });
  const port = await listen(relay.server);
  const inst = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("the app"); });
  const instPort = await listen(inst);
  Object.assign(ctx, { relay, port, inst, instPort });
  c = ctx;
});
afterEach(() => { for (const f of c.closers) f(); c.relay.close(); c.inst.close(); c.inst.closeAllConnections(); rmSync(c.dir, { recursive: true, force: true }); });

function tunnel(name: string) {
  const t = openTunnel({ relay: `http://127.0.0.1:${c.port}`, tunnelHost: TUNNEL_HOST, name, instanceId: "inst_1", key: c.key.privateKey,
    target: { host: "127.0.0.1", port: c.instPort }, publicHost: `${name}.${DOMAIN}`, enabled: () => c.enabled });
  c.closers.push(t.close);
  return t;
}
function get(name: string, o: { method?: string; lang?: string } = {}) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((resolve, reject) => {
    const headers: Record<string, string> = { host: `${name}.${DOMAIN}`, ...(o.lang ? { "accept-language": o.lang } : {}) };
    const req = request({ host: "127.0.0.1", port: c.port, path: "/c/orcie-team", method: o.method ?? "GET", headers, setHost: false }, (res) => {
      let body = ""; res.setEncoding("latin1"); res.on("data", (d) => { body += d; }); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}

const NEVER = "This Orcie is linked, but it hasn't connected to the cloud yet.";
const OFFLINE = "This Orcie isn't connected right now. It may be switched off or offline.";
const OFF = "This Orcie is linked, but its cloud access is turned off.";
const OLD = "isn't connected to the cloud yet. Turn it on in Settings on your own network."; // the text the owner got in #639

describe("#644 audit: which case the page says", () => {
  it("C1: never linked-and-seen, linked-and-offline, and cloud access off each get their own words (none is the old one-size text)", async () => {
    c.cloud.set("ann", { tunnelSeen: null });
    c.cloud.set("bea", { tunnelSeen: Date.UTC(2026, 11, 21, 8) / 1000 });
    c.cloud.set("cid", { tunnelSeen: Date.UTC(2026, 11, 21, 8) / 1000 });
    const never = await get("ann");
    const offline = await get("bea");
    c.enabled = false; tunnel("cid"); await until(() => c.relay.tunnels().includes("cid"));
    const off = await get("cid");
    expect([never.status, never.headers["x-orcie-relay-error"]]).toEqual([502, "instance_offline"]);
    expect([offline.status, offline.headers["x-orcie-relay-error"]]).toEqual([502, "instance_offline"]);
    expect(off.status).toBe(503);
    expect(words(never.body)).toContain(NEVER);
    expect(words(offline.body)).toContain(OFFLINE);
    expect(words(off.body)).toContain(OFF);
    for (const [p, others] of [[never, [OFFLINE, OFF]], [offline, [NEVER, OFF]], [off, [NEVER, OFFLINE]]] as const) {
      for (const o of others) expect(words(p.body)).not.toContain(o);
      expect(words(p.body)).not.toContain(OLD);
    }
    // A name nobody claimed is not "your Orcie is offline": it stays the relay's plain 404.
    const none = await get("zed");
    expect(none.status).toBe(404);
    expect(words(none.body)).not.toContain(NEVER);
  });

  it("C2: the offline page says the day it was last seen, from the cloud's tunnel_seen, in en and zh-CN; never the time", async () => {
    c.cloud.set("bea", { tunnelSeen: Date.UTC(2026, 11, 21, 23, 59) / 1000 });
    const en = await get("bea");
    expect(words(en.body)).toContain("Last seen 21 December 2026.");
    expect(en.body).not.toMatch(/23:59|11:59/);
    const zh = await get("bea", { lang: "zh-CN,zh;q=0.9" });
    expect(zh.headers["content-language"]).toBe("zh-CN");
    expect(words(zh.body)).toContain("这个 Orcie 现在未连接，可能已关机或离线。");
    expect(words(zh.body)).toContain("最近一次在线：2026年12月21日。");
    // Never seen: no "last seen" line at all.
    c.cloud.set("ann", { tunnelSeen: null });
    expect(words((await get("ann")).body)).not.toMatch(/Last seen/);
  });

  // Gap: after an Orcie drops cleanly (its server stopped: the tunnel socket gets a FIN), the relay keeps the dead tunnel listed,
  // since relay.ts only drops a tunnel on "close" and has no "end" handler or idle/ping timeout of its own. The next visitor is
  // forwarded into it and gets the bare errorPage (relay.ts ~443): no Content-Language, no two steps, no "last seen" day.
  it.fails("C1 gap: the first visitor after an Orcie drops cleanly gets the bare error page, not the #644 offline page", async () => {
    c.cloud.set("ann", { tunnelSeen: Date.UTC(2026, 11, 21, 8) / 1000 });
    const t = tunnel("ann");
    await until(() => c.relay.tunnels().includes("ann"));
    expect((await get("ann")).body).toBe("the app");
    t.close();
    await new Promise((r) => setTimeout(r, 500));
    const r = await get("ann");
    expect(r.status).toBe(502);
    expect(words(r.body)).toContain(OFFLINE);
    expect(r.headers["content-language"]).toBe("en");
    expect(words(r.body)).toContain("Last seen 21 December 2026.");
    expect(utf8(r.body).match(/<li>/g)?.length).toBe(2);
  });

  // Gap: the relay itself saw the tunnel, but the page still says "hasn't connected to the cloud yet". The cloud learns
  // tunnel_seen only from the relay's seen report (main.ts: every 600_000 ms) and the relay keeps no record of its own, so an
  // Orcie that connects and drops (Mac asleep, server stopped) before the next report, which is the owner's case in #639,
  // is worded as never connected. (The first get only clears the dead tunnel left by the gap above.)
  it.fails("C1 gap: an Orcie that connected through this relay and dropped before the next seen report is called 'never connected'", async () => {
    c.cloud.set("ann", { tunnelSeen: null });
    const t = tunnel("ann");
    await until(() => c.relay.tunnels().includes("ann"));
    expect((await get("ann")).body).toBe("the app");
    t.close();
    await new Promise((r) => setTimeout(r, 500));
    await get("ann");
    expect(c.relay.tunnels()).not.toContain("ann");
    const r = await get("ann");
    expect(r.status).toBe(502);
    expect(words(r.body)).not.toContain(NEVER);
    expect(words(r.body)).toContain(OFFLINE);
  });
});

describe("#644 audit: the two steps", () => {
  it("C3: step 1 names the real Settings path and button, word for word with the web app's en and zh-CN strings", async () => {
    const en = json("apps/web/src/i18n/en.json");
    const zh = json("apps/web/src/i18n/zh-CN.json");
    c.cloud.set("ann", { tunnelSeen: null });
    const pEn = words((await get("ann")).body);
    const pZh = words((await get("ann", { lang: "zh-CN" })).body);
    expect(pEn).toContain(`go to ${en["side.settings"]} > ${en["settings.section.connections"]} > ${en["settings.cloud.heading"]}, and click “${en["settings.cloud.access.expose"]}”`);
    expect(pZh).toContain(`进入“${zh["side.settings"]}”>“${zh["settings.section.connections"]}”>“${zh["settings.cloud.heading"]}”，点击“${zh["settings.cloud.access.expose"]}”`);
    // Two steps (an ordered list of two) on the relay's pages; the "off" page needs only step 1.
    const html = (await get("ann")).body;
    expect(html.match(/<li>/g)?.length).toBe(2);
    expect(pEn).toContain("Not linked yet? On the machine Orcie runs on, run sudo orcie setup --server (on a Mac, orcie connect) and open the cloud link it prints.");
    expect(pZh).toContain("还没有关联？在运行 Orcie 的机器上运行 sudo orcie setup --server（Mac 上运行 orcie connect），然后打开它显示的云端链接。");
    c.cloud.set("cid", { tunnelSeen: null }); c.enabled = false; tunnel("cid"); await until(() => c.relay.tunnels().includes("cid"));
    expect((await get("cid")).body.match(/<li>/g)?.length).toBe(1);
  });

  it("C3: step 2's `orcie setup --server` does offer the cloud link on a Linux server (source)", () => {
    const src = readFileSync(join(ROOT, "packages/server/src/cli/server-install.ts"), "utf8");
    expect(src).toMatch(/connect.*--from-setup|--from-setup.*connect/);
  });

  // Step 2 is the only "how to link" step, and `setup --server` is refused on a Mac, where the #639 owner runs Orcie ("Mac
  // asleep" in the issue). serverSetup() says "--server is for a Linux box. On a Mac, run `orcie setup`. Nothing changed.", and
  // plain `orcie setup` only hints `orcie connect` for the cloud link, so the page names both commands.
  it("C3 (source): `orcie setup --server` refuses on a Mac and points at plain `orcie setup`", () => {
    const src = readFileSync(join(ROOT, "packages/server/src/cli/server-install.ts"), "utf8");
    expect(src).toContain("if (io.platform === \"darwin\") { say(\"--server is for a Linux box. On a Mac, run `orcie setup`. Nothing changed.\"); return 1; }");
  });
  // Closed by Q120 [automapal-orcie-fe-3]
  it("C3: step 2 also gives a Mac owner a command that links (`orcie connect`), in en and zh-CN", async () => {
    c.cloud.set("ann", { tunnelSeen: null });
    const p = words((await get("ann")).body);
    expect(p).toMatch(/orcie setup(?! --server)|\bMac\b/);
    expect(p).toContain("on a Mac, orcie connect");
    expect(words((await get("ann", { lang: "zh-CN" })).body)).toContain("Mac 上运行 orcie connect");
    expect((await get("ann")).body).toContain("<code>orcie connect</code>");
    const src = readFileSync(join(ROOT, "packages/server/src/cli/ops.ts"), "utf8");
    expect(src).toMatch(/link it to your Automapal account with \\`\$\{d\.prebuilt \? "orcie" : "\.\/orcie"\} connect\\`/);
  });
});

describe("#644 audit: safe to show anyone", () => {
  it("the page is one static page: no script, form or link, CSP none, no-store, HEAD gets no body", async () => {
    c.cloud.set("bea", { tunnelSeen: Date.UTC(2026, 11, 21) / 1000 });
    const r = await get("bea");
    expect(r.body).not.toMatch(/<script|<form|<a |<img|<link/i);
    expect(r.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect((await get("bea", { method: "HEAD" })).body).toBe("");
  });
});
