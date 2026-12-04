// The browser sidecar (agent-browser B2, design in docs/design/agent-browser.md): one per agent with `browser` on.
// Runs Chromium on a virtual display with its own sandbox on, a CDP proxy that refuses the agent's input while the owner holds
// control, and the browser-automation MCP server, reached by the agent's CLI over a Unix socket on a volume shared with the
// agent's container only. No token of the agent's is ever here; nothing is published.
//
// Ported from the legacy harness (harness/src/browser.ts: supervisor, CDP proxy, control state, screenshot and typing),
// adapted under D38: Chromium keeps its sandbox, the debug port and VNC listen on this container's own loopback only, and
// the agent reaches the MCP server through the socket instead of sharing a container with the browser.
import { spawn, execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect, createServer as netServer, isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { upgrade } from "./ws-lite.mjs";

const DISPLAY = ":99", CDP = 9222, PROXY = 9223, EGRESS = 3128;
const PROFILE = "/browser/profile", DOWNLOADS = "/browser/downloads";
const MCP_SOCK = "/sock/mcp.sock", CTL_SOCK = "/tmp/orcie-browser-ctl.sock";
const MCP_CLI = "/opt/mcp/node_modules/@playwright/mcp/cli.js";
const MAX_MCP = 4; // MCP sessions at once (one per running turn)
const ACTIVE_WINDOW_MS = 60_000; // spec 07.1: a page command in the last 60 s makes the session active

// ---- control (owner take-over, help requests) ----
const control = { holder: "agent", since: Date.now(), reason: null, note: null, pending: false };
const waiters = [];
const settle = () => { if (control.holder === "agent" && !control.pending) while (waiters.length) waiters.shift()(); };
const session = { id: 0, since: 0, lastCmd: 0, clients: 0 };
const lastHost = { host: null };

// CDP methods that are housekeeping, not the agent doing something on a page.
const isSetup = (m) => /\.(enable|disable)$/.test(m) || /^(Target\.(setAutoAttach|setDiscoverTargets|getBrowserContexts|getTargets|getTargetInfo|attachToTarget|detachFromTarget|attachToBrowserTarget)|Browser\.(getVersion|setDownloadBehavior)|Runtime\.(runIfWaitingForDebugger|addBinding)|Page\.(setLifecycleEventsEnabled|addScriptToEvaluateOnNewDocument|getFrameTree|createIsolatedWorld)|Emulation\.|Network\.(setCacheDisabled|setExtraHTTPHeaders)|Log\.|Security\.|Inspector\.|Performance\.|Fetch\.)/.test(m);
/**
 * While the owner holds control the agent may only look: housekeeping, screenshots, layout and the DOM and accessibility trees.
 * Everything else is refused, page scripts included (Runtime.evaluate can click and type too), not only Input.* (QA on 6709669).
 */
const readOnly = (m) => isSetup(m) || /^(Page\.(captureScreenshot|getLayoutMetrics|getNavigationHistory)|DOM\.(getDocument|describeNode|querySelector|querySelectorAll|getBoxModel|getOuterHTML|resolveNode|requestChildNodes)|Accessibility\.(getFullAXTree|getPartialAXTree|queryAXTree)|Target\.(getTargets|getTargetInfo))$/.test(m);
export const blocked = (m) => !readOnly(m);
const isActive = () => {
  if (control.holder === "human") return { active: true, reason: "human" };
  if (control.pending) return { active: true, reason: "help-request" };
  if (Date.now() - session.lastCmd < ACTIVE_WINDOW_MS) return { active: true, reason: "recent" };
  return { active: false, reason: "idle" };
};
const startIfIdle = () => { if (!isActive().active) { session.id++; session.since = Date.now(); } };
function noteCommand(method) {
  if (!method || isSetup(method)) return;
  startIfIdle(); session.lastCmd = Date.now();
}

// ---- processes ----
const procs = new Map();
function supervise(name, cmd, args, env = {}) {
  let delay = 1000;
  const go = () => {
    const p = spawn(cmd, typeof args === "function" ? args() : args, { stdio: "ignore", env: { ...process.env, DISPLAY, ...env } });
    procs.set(name, p);
    const t = Date.now();
    p.on("exit", () => { delay = Date.now() - t > 20_000 ? 1000 : Math.min(delay * 2, 10_000); setTimeout(go, delay).unref(); });
    p.on("error", () => {});
  };
  go();
}
const chromiumArgs = () => {
  // A crash leaves lock files that stop the next start.
  try { for (const f of readdirSync(PROFILE)) if (f.startsWith("Singleton")) rmSync(`${PROFILE}/${f}`, { force: true }); } catch { /* none */ }
  // The sandbox stays on (the container's seccomp profile allows its namespaces); never --no-sandbox.
  // All traffic goes through the egress proxy below, loopback included (<-loopback>), and WebRTC cannot go around it. The
  // agent cannot change these flags (QA on 6709669, point 3).
  return [`--remote-debugging-port=${CDP}`, "--remote-debugging-address=127.0.0.1", `--user-data-dir=${PROFILE}`,
    `--proxy-server=http://127.0.0.1:${EGRESS}`, "--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic",
    "--window-position=0,0", "--window-size=1280,800", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage",
    "--disable-infobars", "--hide-crash-restore-bubble", "--disable-session-crashed-bubble", "--password-store=basic", "about:blank"];
};

// ---- CDP proxy: every agent command passes here ----
const fwd = (path, method = "GET") => new Promise((resolve, reject) => {
  const r = httpRequest({ host: "127.0.0.1", port: CDP, path, method }, (x) => {
    const c = []; x.on("data", (d) => c.push(d));
    x.on("end", () => resolve({ status: x.statusCode ?? 502, body: Buffer.concat(c), type: String(x.headers["content-type"] ?? "application/json") }));
  });
  r.on("error", reject); r.end();
});
function hostOf(url) { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; } }
function startProxy() {
  const srv = createServer(async (req, res) => {
    try {
      const r = await fwd(req.url ?? "/", req.method);
      res.writeHead(r.status, { "content-type": r.type });
      res.end(r.type.includes("json") ? r.body.toString().replace(/127\.0\.0\.1:9222|localhost:9222/g, `127.0.0.1:${PROXY}`) : r.body);
    } catch { res.writeHead(502); res.end(); }
  });
  srv.on("upgrade", (req, sock, head) => {
    const client = upgrade(req, sock, head); if (!client) return;
    const up = new WebSocket(`ws://127.0.0.1:${CDP}${req.url}`); up.binaryType = "arraybuffer";
    const queue = [];
    up.onopen = () => { for (const q of queue.splice(0)) up.send(q); };
    up.onmessage = (e) => client.send(typeof e.data === "string" ? e.data : Buffer.from(e.data));
    up.onclose = () => client.close(); up.onerror = () => client.close();
    session.clients++;
    client.onClose = () => { session.clients--; try { up.close(); } catch { /* gone */ } };
    client.onMessage = (m) => {
      const text = m.data.toString();
      let j; try { j = JSON.parse(text); } catch { j = undefined; }
      const method = String(j?.method ?? "");
      noteCommand(method);
      if (method === "Page.navigate" && typeof j?.params?.url === "string") lastHost.host = hostOf(j.params.url);
      // Enforced here, not only hidden in the UI (spec 07.1): while the owner holds control the agent cannot act on pages.
      if (control.holder === "human" && blocked(method)) {
        client.send(JSON.stringify({ id: j.id, ...(j.sessionId ? { sessionId: j.sessionId } : {}), error: { code: -32000, message: "The owner has taken control of this browser. Wait until they hand it back." } }));
        return;
      }
      up.readyState === 1 ? up.send(text) : queue.push(text);
    };
  });
  srv.listen(PROXY, "127.0.0.1");
}

// ---- the MCP server, one process per connection on the shared socket ----
function startMcpBridge() {
  let open = 0;
  rmSync(MCP_SOCK, { force: true });
  const srv = netServer((sock) => {
    if (open >= MAX_MCP) { sock.destroy(); return; }
    open++;
    const child = spawn(process.execPath, [MCP_CLI, "--cdp-endpoint", `http://127.0.0.1:${PROXY}`, "--output-dir", DOWNLOADS], {
      stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH, HOME: "/tmp", DISPLAY },
    });
    sock.pipe(child.stdin); child.stdout.pipe(sock);
    const done = () => { child.kill("SIGTERM"); sock.destroy(); };
    let closed = false;
    const once = () => { if (closed) return; closed = true; open--; done(); };
    sock.on("close", once); sock.on("error", once); child.on("exit", once); child.on("error", once);
  });
  srv.listen(MCP_SOCK, () => chmodSync(MCP_SOCK, 0o600));
}

// ---- egress proxy: the public internet only ----
/**
 * Refuses loopback, private (10/8, 172.16/12, 192.168/16), CGNAT and Tailscale (100.64/10), link-local (169.254/16, with the
 * cloud metadata address), multicast and reserved ranges, and their IPv6 forms. The name is resolved here and the connection
 * goes to the checked address, so a name that later resolves elsewhere (DNS rebinding) changes nothing.
 */
export function publicAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224);
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return publicAddress(mapped[1]);
    return !(x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8:"));
  }
  return false;
}
async function resolvePublic(host) {
  const h = host.replace(/^\[|\]$/g, "");
  const all = isIP(h) ? [{ address: h }] : await lookup(h, { all: true, verbatim: true });
  // Every answer must be public, so a name with one private record cannot be used to reach it.
  if (!all.length || !all.every((r) => publicAddress(r.address))) return undefined;
  return all[0].address;
}
const refusals = { count: 0 };
function startEgress() {
  const deny = (sock, why) => { refusals.count++; sock.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nOrcie: ${why}\n`); };
  const srv = createServer(async (req, res) => {
    // Plain http:// through the proxy.
    let u; try { u = new URL(req.url ?? ""); } catch { res.writeHead(400); return res.end(); }
    if (u.protocol !== "http:") { res.writeHead(400); return res.end(); }
    let ip; try { ip = await resolvePublic(u.hostname); } catch { ip = undefined; }
    if (!ip) { refusals.count++; res.writeHead(403, { "content-type": "text/plain" }); return res.end("Orcie: this browser can only open public internet addresses\n"); }
    const headers = { ...req.headers }; delete headers["proxy-connection"]; delete headers["proxy-authorization"];
    const up = httpRequest({ host: ip, port: Number(u.port || 80), method: req.method, path: u.pathname + u.search, headers, setHost: false }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  // https:// and anything else: CONNECT host:port.
  srv.on("connect", async (req, sock, head) => {
    sock.on("error", () => {});
    const m = /^(\[[0-9a-fA-F:.]+\]|[^:\s]+):(\d{1,5})$/.exec(req.url ?? "");
    if (!m) return deny(sock, "bad request");
    let ip; try { ip = await resolvePublic(m[1]); } catch { ip = undefined; }
    if (!ip) return deny(sock, "this browser can only open public internet addresses");
    const up = netConnect({ host: ip, port: Number(m[2]) }, () => { sock.write("HTTP/1.1 200 Connection established\r\n\r\n"); if (head?.length) up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on("error", () => sock.destroy());
    sock.on("close", () => up.destroy());
  });
  srv.listen(EGRESS, "127.0.0.1");
}

// ---- control socket, used by `ctl.mjs` (the server runs it with docker exec; no port) ----
const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { env: { ...process.env, DISPLAY }, encoding: "buffer", maxBuffer: 30 * 1024 * 1024, timeout: 15000 }, (e, out) => (e ? reject(e) : resolve(out))));
async function pageInfo() {
  try {
    const r = await fwd("/json/list");
    const p = JSON.parse(r.body.toString()).find((x) => x.type === "page");
    return { running: true, host: p?.url ? hostOf(p.url) : null, title: p?.title ?? null };
  } catch { return { running: false, host: null, title: null }; }
}
const view = () => ({ ...control });
async function command(c) {
  switch (c.cmd) {
    case "state": { const a = isActive(); return { ...(await pageInfo()), control: view(), active: a.active, reason: a.reason, session: session.id, since: session.since, lastCommandAt: session.lastCmd || null, egressRefused: refusals.count }; }
    case "request": startIfIdle(); Object.assign(control, { pending: true, reason: String(c.reason ?? "").slice(0, 500) || "help needed", note: null }); return view();
    case "wait": {
      if (control.holder === "agent" && !control.pending) return view();
      const ms = Math.min(Math.max(Number(c.timeout) || 900, 1), 3600) * 1000;
      await new Promise((resolve) => { const t = setTimeout(resolve, ms); waiters.push(() => { clearTimeout(t); resolve(); }); });
      return view();
    }
    case "take": startIfIdle(); Object.assign(control, { holder: "human", since: Date.now(), pending: false }); return view();
    case "release": Object.assign(control, { holder: "agent", since: Date.now(), pending: false, note: String(c.note ?? "").slice(0, 1000) || null }); settle(); return view();
    case "cancel": Object.assign(control, { pending: false, reason: null }); settle(); return view();
    case "type": {
      if (control.holder !== "human") return { error: "take control first" };
      const text = String(c.text ?? "");
      if (!text || text.length > 10_000) return { error: "text required (at most 10000 characters)" };
      await run("xdotool", ["type", "--clearmodifiers", "--delay", "8", "--", text]);
      if (c.submit) await run("xdotool", ["key", "Return"]);
      return { ok: true };
    }
    case "screenshot": return { png: (await run("import", ["-window", "root", "png:-"])).toString("base64") };
    case "restart":
      Object.assign(control, { holder: "agent", pending: false, reason: null, note: null }); settle();
      procs.get("chromium")?.kill("SIGTERM"); return { restarted: true };
    default: return { error: "unknown command" };
  }
}
function startControl() {
  rmSync(CTL_SOCK, { force: true });
  const srv = netServer((sock) => {
    let buf = "";
    sock.on("data", async (d) => {
      buf += d; if (buf.length > 64 * 1024) return sock.destroy();
      const nl = buf.indexOf("\n"); if (nl < 0) return;
      let out;
      try { out = await command(JSON.parse(buf.slice(0, nl))); } catch (e) { out = { error: e instanceof Error ? e.message.slice(0, 200) : "failed" }; }
      sock.end(`${JSON.stringify(out)}\n`);
    });
    sock.on("error", () => {});
  });
  srv.listen(CTL_SOCK, () => chmodSync(CTL_SOCK, 0o600));
}

async function main() {
  for (const d of [PROFILE, DOWNLOADS]) mkdirSync(d, { recursive: true, mode: 0o700 });
  supervise("xvfb", "Xvfb", [DISPLAY, "-nolisten", "tcp", "-screen", "0", "1280x800x24", "-noreset"]);
  for (let i = 0; i < 50 && !existsSync("/tmp/.X11-unix/X99"); i++) await new Promise((r) => setTimeout(r, 100));
  // The live view (B3) reads the display through this, over `docker exec` from the server: loopback here only, never published.
  supervise("x11vnc", "x11vnc", ["-display", DISPLAY, "-forever", "-shared", "-nopw", "-rfbport", "5900", "-localhost", "-quiet"]);
  startEgress();
  supervise("chromium", "chromium", chromiumArgs);
  startProxy();
  startMcpBridge();
  startControl();
  process.on("SIGTERM", () => { for (const p of procs.values()) p.kill("SIGTERM"); process.exit(0); });
}

if (process.argv[1]?.endsWith("main.mjs")) void main();
