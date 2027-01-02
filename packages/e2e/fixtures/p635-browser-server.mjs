// #635 / Q158 [automapal-orcie-fe]: a real Orcie server (the built dist, as every e2e server runs) whose agent browser sidecar
// is a real Chromium on a persistent profile, for p635-signin-holds.spec.ts. Playwright loads specs as CommonJS, and the server's
// modules are ESM (import.meta), so the spec can't start it in-process: it spawns this file instead.
//
// Usage: node p635-browser-server.mjs <profile dir> <"headless-shell" | "restart">
//   restart: full Chromium, the profile seeded by keepSessionCookies before each start, as the sidecar's main.mjs does.
// Prints one JSON line when ready: { url, control, cookie, csrf, agentId, dmId }. `url` is the server (the spec makes the owner's
// calls there itself: take, release); `control` drives what only a test can: the page, the sweep, the clock and the help flag.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { startServer } from "../../server/dist/adapters/http/server.js";
import { createClaudeProvider } from "../../server/dist/adapters/claude-provider.js";
import { openFileCredentials } from "../../server/dist/adapters/file-credentials.js";
import { FakeRuntime } from "../../server/dist/adapters/fake-runtime.js";
import { createAgentContainers } from "../../server/dist/domain/agent-containers.js";
import { createProviderRegistry } from "../../server/dist/domain/provider-registry.js";
import { base32Decode, codeAt } from "../../server/dist/domain/totp.js";
import { keepSessionCookies } from "../../browser/src/profile.mjs";

const [profile, mode = "headless-shell"] = process.argv.slice(2);
if (!profile) { console.error("usage: p635-browser-server.mjs <profile dir> [headless-shell|restart]"); process.exit(2); }
const IDLE_MS = 10 * 60_000;

/** The agent runtime with no Docker: turns answer from a stub; the browser sidecar is the Chromium. `control` is the sidecar's
 *  control answer, as main.mjs gives it: who holds the browser and whether help is pending. */
class ChromiumRuntime extends FakeRuntime {
  ctx = undefined;
  starts = [];
  removed = [];
  opened = []; // the tabs each start opened with (a restored tab would be one)
  control = { holder: "agent", pending: false };
  async startBrowser(spec) {
    this.starts.push(spec.agentId);
    if (mode === "restart") {
      keepSessionCookies(profile);
      this.ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, timeout: 120_000 });
      await new Promise((r) => setTimeout(r, 500)); // a restored tab would open by now
    } else {
      this.ctx = await chromium.launchPersistentContext(profile, { headless: true });
    }
    this.opened.push(this.ctx.pages().map((p) => p.url()));
  }
  async removeBrowser(agentId) { this.removed.push(agentId); await this.ctx?.close(); this.ctx = undefined; }
  async inspectBrowser() { return { state: this.ctx ? "running" : "missing" }; }
  async freeMemoryMb() { return undefined; }
  async browserControl(_agentId, command) {
    if (!this.ctx) return undefined;
    if (command.cmd === "hold" || command.cmd === "unhold") return { held: command.cmd === "hold" };
    if (command.cmd === "take") this.control = { holder: "human", pending: false };
    if (command.cmd === "release" || command.cmd === "cancel") this.control = { holder: "agent", pending: false };
    return { running: true, url: this.ctx.pages()[0]?.url() ?? "about:blank", title: "", control: { ...this.control, since: 1 }, session: 1 };
  }
  async page() { return this.ctx.pages()[0] ?? await this.ctx.newPage(); }
}

const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "p635-server-"));
const runtime = new ChromiumRuntime();
const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
let now = Date.now(); // starts now, so the 2FA code below is valid; the sweeps move it
const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir, browser: { image: "orcie-browser:1", seccompProfile: "/opt/x/chromium.json" } });
const providers = createProviderRegistry();
const turn = async () => new Response([{ type: "session", id: "s-1" }, { type: "text", text: "done" }].map((x) => JSON.stringify(x) + "\n").join(""));
providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: turn }));
const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, browserAvailable: true, clock: { now: () => new Date(now) },
  serverKeyPath: join(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "p635-key-")), "automapal-orcie", "server.key"),
  browserMax: 10, browserIdleMs: IDLE_MS, browserReadyMs: 30_000 });

// The owner, signed in past 2FA (the browser routes need it).
const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0];
const csrfOf = async () => (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()).csrfToken;
let csrf = await csrfOf();
const call = (method, path, body) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const { secret } = await (await call("POST", "/api/2fa/enroll", {})).json();
const conf = await call("POST", "/api/2fa/confirm", { code: codeAt(base32Decode(secret), Math.floor(now / 30_000)) });
if (conf.status !== 200) throw new Error(`2fa confirm: ${conf.status} ${await conf.text()}`);
cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] || cookie;
csrf = await csrfOf();
const hired = await call("POST", "/api/agents", { name: "Signer", providerId: "claude", model: "sonnet" });
if (hired.status !== 201) throw new Error(`hire: ${hired.status} ${await hired.text()}`);
const agent = await hired.json();

const ctl = createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const ok = (v) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
  try {
    switch (req.url) {
      case "/turn": { // one agent turn: it leases the sidecar (starting it if it isn't up) and releases it when it ends
        const r = await call("POST", `/api/conversations/${agent.dmId}/messages`, { text: "go on", clientMessageId: `c-${Math.random().toString(36).slice(2)}` });
        await srv.idle();
        return ok({ status: r.status });
      }
      case "/idle": await srv.idle(); return ok({});
      case "/help": runtime.control = { holder: "agent", pending: true }; return ok({}); // request_browser_help marks it in the sidecar
      case "/advance": now += Number(body.ms ?? 0); return ok({}); // the clock only, no sweep
      case "/sweep": now += Number(body.ms ?? 0); await srv.browserSweep(); return ok({});
      case "/goto": { const p = await runtime.page(); await p.goto(body.url); return ok({ h1: await p.locator("h1").textContent({ timeout: 2_000 }) }); }
      case "/state": return ok({ starts: runtime.starts, removed: runtime.removed, opened: runtime.opened });
      case "/stop": ok({}); await stop(); return;
      default: res.writeHead(404); res.end();
    }
  } catch (e) { res.writeHead(500); res.end(String(e?.stack ?? e)); }
});
await new Promise((r) => ctl.listen(0, "127.0.0.1", r));

let stopping = false;
async function stop() {
  if (stopping) return; stopping = true;
  ctl.close();
  await srv.stop().catch(() => undefined);
  await runtime.ctx?.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGTERM", () => void stop());
console.log(JSON.stringify({ url: srv.url, control: `http://127.0.0.1:${ctl.address().port}`, cookie, csrf, agentId: agent.id, dmId: agent.dmId }));
