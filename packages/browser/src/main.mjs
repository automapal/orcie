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
import { createServer as netServer } from "node:net";
import { upgrade } from "./ws-lite.mjs";

const DISPLAY = ":99", CDP = 9222, PROXY = 9223;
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
/** What the agent may not do while the owner holds control: input, navigation, and opening or closing tabs. */
export const blocked = (m) => /^Input\./.test(m) || /^Page\.(navigate|navigateToHistoryEntry|reload|close|handleJavaScriptDialog)$/.test(m) || /^Target\.(createTarget|closeTarget)$/.test(m) || /^Runtime\.(evaluate|callFunctionOn)$/.test(m);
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
  return [`--remote-debugging-port=${CDP}`, "--remote-debugging-address=127.0.0.1", `--user-data-dir=${PROFILE}`,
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
    case "state": { const a = isActive(); return { ...(await pageInfo()), control: view(), active: a.active, reason: a.reason, session: session.id, since: session.since, lastCommandAt: session.lastCmd || null }; }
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
  supervise("chromium", "chromium", chromiumArgs);
  startProxy();
  startMcpBridge();
  startControl();
  process.on("SIGTERM", () => { for (const p of procs.values()) p.kill("SIGTERM"); process.exit(0); });
}

if (process.argv[1]?.endsWith("main.mjs")) void main();
