// The browser sidecar (agent-browser B2, design in docs/design/agent-browser.md): one per agent with `browser` on.
// Runs Chromium on a virtual display with its own sandbox on, a CDP proxy that refuses the agent's input while the owner holds
// control, and the browser-automation MCP server, reached by the agent's CLI over a Unix socket on a volume shared with the
// agent's container only. No token of the agent's is ever here; nothing is published.
//
// Ported from the legacy harness (harness/src/browser.ts: supervisor, CDP proxy, control state, screenshot and typing),
// adapted under D38: Chromium keeps its sandbox and is driven over --remote-debugging-pipe, so only this process holds raw
// CDP; VNC is a Unix socket; the agent reaches the MCP server through the socket, and only the tools listed below.
import { spawn, execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
export { publicAddress } from "./egress.mjs";
import { upgrade } from "./ws-lite.mjs";
import { FILL_FN } from "./fill.mjs";
import { holdAllows, holdHosts, navigateAllowed } from "./hold.mjs";
import { COVERED, createCacheHold } from "./nocache.mjs";
import { createFillGuard } from "./fillguard.mjs";
import { createDownloads, dropSaved, listSaved, readSaved } from "./downloads.mjs";
import { keepSessionCookies } from "./profile.mjs";

const DISPLAY = ":99", PROXY = 9223;
/** The egress proxy container, the only thing this sidecar's network reaches (set by the server; host:port). */
const EGRESS = /^[a-z0-9.-]{1,64}:\d{1,5}$/.test(process.env.ORCIE_EGRESS ?? "") ? process.env.ORCIE_EGRESS : "orcie-egress:3128";
const VNC_SOCK = "/tmp/orcie-vnc.sock";
const PROFILE = "/browser/profile", DOWNLOADS = "/browser/downloads";
// #568: finished downloads land here (named, under the per-file cap); the server copies them to the agent's storage and removes them.
const SAVED = "/browser/saved", SAVED_TMP = "/browser/saved/.part";
const DOWNLOAD_MAX_BYTES = Math.max(1, Number(process.env.ORCIE_DOWNLOAD_MAX_MB) || 100) * 1024 * 1024;
const MCP_SOCK = "/sock/mcp.sock", CTL_SOCK = "/tmp/orcie-browser-ctl.sock";
const MCP_CLI = "/opt/mcp/node_modules/@playwright/mcp/cli.js";
const MAX_MCP = 1; // one MCP session (and so one CDP client) at a time: Chromium has one pipe

/**
 * The browser tools the agent may call (backend on 6709669). Not browser_run_code_unsafe (it runs code in the MCP server's
 * process, RCE-equivalent), nor browser_file_upload or browser_drop (they send files from this container, the browser profile
 * with its cookies included, to a page). The agent's CLI allowlist and hook list the same names; this bridge enforces it too.
 */
export const BROWSER_TOOLS = ["browser_close", "browser_resize", "browser_console_messages", "browser_handle_dialog", "browser_emulate_media",
  "browser_evaluate", "browser_find", "browser_fill_form", "browser_press_key", "browser_type", "browser_navigate", "browser_navigate_back",
  "browser_network_requests", "browser_network_request", "browser_take_screenshot", "browser_snapshot", "browser_click", "browser_drag",
  "browser_hover", "browser_select_option", "browser_tabs", "browser_wait_for"];
const ACTIVE_WINDOW_MS = 60_000; // spec 07.1: a page command in the last 60 s makes the session active

// ---- control (owner take-over, help requests) ----
const control = { holder: "agent", since: Date.now(), reason: null, note: null, pending: false };
const waiters = [];
const settle = () => { if (control.holder === "agent" && !control.pending) while (waiters.length) waiters.shift()(); };
const session = { id: 0, since: 0, lastCmd: 0, clients: 0 };
const lastHost = { host: null };
/**
 * D69: the held entries' hosts while a turn of the agent holds a password, null when none does (set and lifted by the server).
 * Starts as [] (closed: every browser tool refused) until the server says which, so a sidecar started or restarted during a
 * hold is never open.
 */
const hold = { hosts: [] };

// CDP methods that are housekeeping, not the agent doing something on a page (they do not make the session "active").
const isSetup = (m) => /\.(enable|disable)$/.test(m) || /^(Target\.(setAutoAttach|setDiscoverTargets|getBrowserContexts|getTargets|getTargetInfo|attachToTarget|detachFromTarget|attachToBrowserTarget)|Browser\.(getVersion|setDownloadBehavior)|Runtime\.(runIfWaitingForDebugger|addBinding)|Page\.(setLifecycleEventsEnabled|addScriptToEvaluateOnNewDocument|getFrameTree|createIsolatedWorld)|Emulation\.|Network\.(setCacheDisabled|setExtraHTTPHeaders)|Log\.|Security\.|Inspector\.|Performance\.|Fetch\.)/.test(m);
/**
 * While the owner holds control the agent may only look (backend and QA on 6709669): turning domains on or off (not Fetch,
 * which can answer the page's requests), finding targets, screenshots, layout, and the DOM and accessibility trees. Everything
 * else is refused: input, navigation, tabs, page scripts (Runtime.evaluate, compileScript, runScript, callFunctionOn,
 * Debugger.evaluateOnCallFrame), DOM writes, Target.sendMessageToTarget, Fetch.*, and scripts for the next page.
 */
const readOnly = (m) => (/^(Page|DOM|CSS|Accessibility|Runtime|Network|Log|Inspector|Performance|Security|Target|Emulation|Overlay)\.(enable|disable)$/.test(m))
  || /^(Browser\.getVersion|Target\.(getTargets|getTargetInfo|getBrowserContexts|setDiscoverTargets|setAutoAttach|attachToTarget|detachFromTarget)|Runtime\.runIfWaitingForDebugger|Page\.(getFrameTree|captureScreenshot|getLayoutMetrics|getNavigationHistory)|DOM\.(getDocument|describeNode|querySelector|querySelectorAll|getBoxModel|getOuterHTML|resolveNode|requestChildNodes)|Accessibility\.(getFullAXTree|getPartialAXTree|queryAXTree))$/.test(m);
export const blocked = (m) => !readOnly(m);
/**
 * Downloads go only where this process says (#568; agent-browser.md "Downloads"). The agent's Playwright sends its own
 * setDownloadBehavior (allow, into its output folder) when it attaches, so these are answered with success and never reach Chromium, whoever holds control and
 * whatever session the message names. Target.sendMessageToTarget (the legacy wrapper, which would carry any method inside a
 * string) is refused outright; Playwright uses flattened sessions, never the wrapper.
 */
const DOWNLOAD_METHODS = new Set(["Browser.setDownloadBehavior", "Page.setDownloadBehavior"]);
export function clientVerdict(method) {
  if (DOWNLOAD_METHODS.has(method)) return "answer";
  if (method === "Target.sendMessageToTarget") return "refuse";
  return "forward";
}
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
  // #635: a restart (after the idle sweep, an upgrade) would drop the owner's session-only sign-in cookies; keep them.
  keepSessionCookies(PROFILE);
  // The sandbox stays on (the container's seccomp profile allows its namespaces); never --no-sandbox. CDP over a pipe (fds 3
  // and 4), never a TCP port. All traffic goes to the egress proxy container, loopback included; WebRTC cannot go around it,
  // and the sidecar's --internal network has no other way out anyway.
  return ["--remote-debugging-pipe", `--user-data-dir=${PROFILE}`,
    `--proxy-server=http://${EGRESS}`, "--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic",
    "--window-position=0,0", "--window-size=1280,800", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage",
    "--disable-infobars", "--hide-crash-restore-bubble", "--disable-session-crashed-bubble", "--password-store=basic",
    // Owner's report (2026-12-05): Google refused sign-in, "This browser or app may not be secure". Driving Chromium over
    // --remote-debugging-pipe sets navigator.webdriver = true, which sites read as a bot. The agent and the owner use this
    // browser as the owner's own: report it as an ordinary browser. Nothing else about the sandbox or the proxy changes.
    "--disable-blink-features=AutomationControlled",
    // D67 rule 2: no back/forward cache, so going back to a page vault_fill filled loads it again, empty, as a new document.
    "--disable-back-forward-cache", "about:blank"];
};
function hostOf(url) { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; } }

// ---- CDP hub: Chromium's one pipe, shared by this process and at most one agent client ----
const cdp = { proc: null, buf: "", nextId: 1, pending: new Map(), client: null, clientSessions: new Set(), internalSessions: new Set(), version: null };
function cdpWrite(msg) { if (cdp.proc?.stdio[3]?.writable) cdp.proc.stdio[3].write(`${JSON.stringify(msg)}\0`); }
function onChromiumMessage(text) {
  let j; try { j = JSON.parse(text); } catch { return; }
  if (typeof j.id === "number") {
    const p = cdp.pending.get(j.id); if (!p) return;
    cdp.pending.delete(j.id);
    if (p.internal) { j.error ? p.reject(new Error(j.error.message ?? "cdp error")) : p.resolve(j.result); return; }
    if (j.result?.sessionId && p.client === cdp.client) cdp.clientSessions.add(j.result.sessionId);
    // A new browser context gets downloads denied before the client learns its id, so no page in it can download first.
    const ctx = p.method === "Target.createBrowserContext" ? j.result?.browserContextId : undefined;
    if (typeof ctx === "string") { gateClient(allowDownloads(ctx), JSON.stringify({ ...j, id: p.origId }), p.client); return; }
    toClient(JSON.stringify({ ...j, id: p.origId }), p.client);
    return;
  }
  // Any context this process hasn't denied yet (one made some other way) gets the deny as soon as a target in it shows up.
  const seenCtx = j.params?.targetInfo?.browserContextId;
  if ((j.method === "Target.targetCreated" || j.method === "Target.attachedToTarget") && typeof seenCtx === "string" && !allowed.has(seenCtx)) void allowDownloads(seenCtx);
  if (j.method === "Browser.downloadWillBegin" && j.params) downloads.begin(j.params);
  if (j.method === "Browser.downloadProgress" && j.params) downloads.progress(j.params);
  // Events: never this process's own sessions to the client.
  if (j.sessionId && cdp.internalSessions.has(j.sessionId)) return;
  if (j.method === "Target.attachedToTarget" && j.params?.sessionId && !j.sessionId) {
    cdp.clientSessions.add(j.params.sessionId);
    // While a password is held, a tab the client is told about (paused until it says run) first gets the cache and service
    // worker turned off, so its first load can't come from either.
    const ti = j.params.targetInfo;
    if (cacheHold.held() && ti && COVERED.has(ti.type)) { gateClient(cacheHold.add(ti.targetId, ti.type), text); return; }
  }
  if (j.method === "Target.detachedFromTarget" && j.params?.sessionId && holdSessions.has(j.params.sessionId)) { cacheHold.gone(holdSessions.get(j.params.sessionId)); holdSessions.delete(j.params.sessionId); }
  if (j.method === "Target.detachedFromTarget" && j.params?.sessionId) { cdp.internalSessions.delete(j.params.sessionId); cdp.clientSessions.delete(j.params.sessionId); if (internal.pageSession === j.params.sessionId) { internal.pageSession = null; internal.pageTargetId = null; } }
  toClient(text);
}
/**
 * Messages to the client keep Chromium's order: while one waits on something (`gateClient`), the ones after it queue behind it.
 */
let clientGate = null;
function toClient(text, client = cdp.client) {
  if (!clientGate) { client?.send(text); return; }
  const g = clientGate = clientGate.then(() => client?.send(text));
  void g.then(() => { if (clientGate === g) clientGate = null; });
}
function gateClient(wait, text, client = cdp.client) {
  const g = clientGate = (clientGate ?? Promise.resolve()).then(() => wait).catch(() => {}).then(() => client?.send(text));
  void g.then(() => { if (clientGate === g) clientGate = null; });
}
/** The hold's own sessions (sessionId -> targetId), with the cache and service workers off in them (nocache.mjs). */
const holdSessions = new Map();
const cacheHold = createCacheHold({
  targets: async () => (await cdpCall("Target.getTargets")).targetInfos ?? [],
  open: async (targetId) => {
    const { sessionId } = await cdpCall("Target.attachToTarget", { targetId, flatten: true });
    cdp.internalSessions.add(sessionId); holdSessions.set(sessionId, targetId);
    return {
      send: (method, params) => cdpCall(method, params, sessionId),
      close: () => { holdSessions.delete(sessionId); return cdpCall("Target.detachFromTarget", { sessionId }).finally(() => cdp.internalSessions.delete(sessionId)); },
    };
  },
});
// The sidecar starts held (hold.hosts = []), so the overrides start on too; a sweep also catches tabs opened with no client.
void cacheHold.on();
setInterval(() => { if (cacheHold.held()) void cacheHold.sweep(); }, 1000).unref();
/** Contexts whose download behavior this process has set ("" is the default context); cleared when Chromium restarts. */
const allowed = new Set();
/** Files are written as <guid> in DOWNLOADS ("allowAndName"); downloads.mjs renames or refuses them. */
function allowDownloads(browserContextId) {
  allowed.add(browserContextId ?? "");
  return cdpCall("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: SAVED_TMP, eventsEnabled: true, ...(browserContextId ? { browserContextId } : {}) }).then(() => undefined, () => undefined);
}
const downloads = createDownloads({
  dir: SAVED, partDir: SAVED_TMP, maxBytes: DOWNLOAD_MAX_BYTES,
  cancel: (guid) => cdpCall("Browser.cancelDownload", { guid }),
  onSaved: (f) => console.log(JSON.stringify({ download: "saved", ...f })),
  onRefused: (f) => { refusedDownloads.push(f); if (refusedDownloads.length > 50) refusedDownloads.shift(); console.log(JSON.stringify({ download: "refused", ...f })); },
});
/** Refusals the server has not read yet (the `downloads` command hands them over once). */
const refusedDownloads = [];
/** A command from this process (status, typing for the owner); never refused. */
function cdpCall(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    if (!cdp.proc) return reject(new Error("the browser is not running"));
    const id = cdp.nextId++;
    const t = setTimeout(() => { cdp.pending.delete(id); reject(new Error("the browser did not answer")); }, 10_000);
    cdp.pending.set(id, { internal: true, resolve: (r) => { clearTimeout(t); resolve(r); }, reject: (e) => { clearTimeout(t); reject(e); } });
    cdpWrite({ id, method, params, ...(sessionId ? { sessionId } : {}) });
  });
}
function startChromium() {
  let delay = 1000;
  const go = () => {
    const p = spawn("chromium", chromiumArgs(), { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: { ...process.env, DISPLAY } });
    cdp.proc = p; cdp.buf = ""; procs.set("chromium", p);
    p.stdio[4].on("data", (d) => {
      cdp.buf += d.toString();
      let z; while ((z = cdp.buf.indexOf("\0")) >= 0) { const m = cdp.buf.slice(0, z); cdp.buf = cdp.buf.slice(z + 1); onChromiumMessage(m); }
    });
    p.stdio[3].on("error", () => {}); p.stdio[4].on("error", () => {});
    const t = Date.now();
    p.on("exit", () => {
      cdp.proc = null; internal.pageSession = null; internal.pageTargetId = null; cdp.internalSessions.clear(); allowed.clear(); holdSessions.clear(); cacheHold.reset();
      guard.reset(); // D67: no filled document or value outlives the browser
      for (const [, q] of cdp.pending) q.internal ? q.reject(new Error("the browser restarted")) : undefined;
      cdp.pending.clear(); cdp.client?.close();
      delay = Date.now() - t > 20_000 ? 1000 : Math.min(delay * 2, 10_000); setTimeout(go, delay).unref();
    });
    p.on("error", () => {});
    void cdpCall("Browser.getVersion").then((v) => { cdp.version = v; }, () => {});
    // Every start, before the agent can connect a client: the default context saves downloads under the cap.
    void allowDownloads();
  };
  go();
}
/** The agent's single CDP client (the MCP server), on this container's loopback: the HTTP discovery Playwright reads, then a WebSocket. */
function startProxy() {
  const srv = createServer(async (req, res) => {
    const path = (req.url ?? "/").replace(/\/$/, "");
    if (path === "/json/version") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ Browser: cdp.version?.product ?? "Chromium", "Protocol-Version": cdp.version?.protocolVersion ?? "1.3", webSocketDebuggerUrl: `ws://127.0.0.1:${PROXY}/devtools/browser/orcie` }));
    }
    res.writeHead(404); res.end();
  });
  srv.on("upgrade", (req, sock, head) => {
    if (req.url !== "/devtools/browser/orcie") { sock.end("HTTP/1.1 404 Not Found\r\n\r\n"); return; }
    // One MCP session at a time (MAX_MCP), so an older client still here is one whose session already ended: replace it.
    cdp.client?.close();
    const client = upgrade(req, sock, head); if (!client) return;
    cdp.client = client; cdp.clientSessions.clear(); session.clients++;
    client.onClose = () => {
      session.clients--;
      if (cdp.client !== client) return;
      cdp.client = null;
      for (const [id, q] of cdp.pending) if (!q.internal) cdp.pending.delete(id);
      // What this client set up stays with Chromium (one pipe), so undo it: its sessions, auto-attach and discovery.
      for (const sid of cdp.clientSessions) cdpCall("Target.detachFromTarget", { sessionId: sid }).catch(() => {});
      cdp.clientSessions.clear();
      cdpCall("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
      cdpCall("Target.setDiscoverTargets", { discover: false }).catch(() => {});
    };
    client.onMessage = (m) => {
      let j; try { j = JSON.parse(m.data.toString()); } catch { return; }
      if (typeof j?.id !== "number" || typeof j.method !== "string") return;
      const method = j.method;
      const sid = j.sessionId ? { sessionId: j.sessionId } : {};
      const verdict = clientVerdict(method);
      if (verdict === "answer") { client.send(JSON.stringify({ id: j.id, ...sid, result: {} })); return; }
      if (verdict === "refuse") { client.send(JSON.stringify({ id: j.id, ...sid, error: { code: -32000, message: `${method} is not available in this browser` } })); return; }
      noteCommand(method);
      if (method === "Page.navigate" && typeof j?.params?.url === "string") lastHost.host = hostOf(j.params.url);
      // Enforced here, not only hidden in the UI (spec 07.1): while the owner holds control the agent can only look.
      if (control.holder === "human" && blocked(method)) {
        client.send(JSON.stringify({ id: j.id, ...sid, error: { code: -32000, message: "The owner has taken control of this browser. Wait until they hand it back." } }));
        return;
      }
      if (!cdp.proc) { client.send(JSON.stringify({ id: j.id, error: { code: -32000, message: "the browser is restarting" } })); return; }
      const id = cdp.nextId++;
      cdp.pending.set(id, { internal: false, client, origId: j.id, method });
      cdpWrite({ ...j, id });
    };
  });
  srv.listen(PROXY, "127.0.0.1");
}
const internal = { pageSession: null, pageTargetId: null };
// ---- D67: QA's vault_fill rules (fillguard.mjs). The scripted origins are kept beside the profile, which outlives a restart. ----
const SCRIPTED_FILE = "/browser/orcie-scripted-origins.json";
const guard = createFillGuard({
  load: () => JSON.parse(readFileSync(SCRIPTED_FILE, "utf8")),
  save: (v) => writeFileSync(SCRIPTED_FILE, JSON.stringify(v), { mode: 0o600 }),
});
/** What the guard asks the browser, over this process's own CDP session (never the agent's). */
const guardPage = {
  async urls() { const { targetInfos } = await cdpCall("Target.getTargets"); return (targetInfos ?? []).filter((t) => t.type === "page").map((t) => String(t.url ?? "")); },
  async loaderOf(targetId) {
    const { targetInfos } = await cdpCall("Target.getTargets");
    if (!(targetInfos ?? []).some((t) => t.targetId === targetId)) return undefined;
    let sid = internal.pageTargetId === targetId ? internal.pageSession : null, temp = false;
    if (!sid) { ({ sessionId: sid } = await cdpCall("Target.attachToTarget", { targetId, flatten: true })); cdp.internalSessions.add(sid); temp = true; }
    try { const { frameTree } = await cdpCall("Page.getFrameTree", {}, sid); return frameTree?.frame?.loaderId; }
    finally { if (temp) { cdpCall("Target.detachFromTarget", { sessionId: sid }).catch(() => {}); cdp.internalSessions.delete(sid); } }
  },
};
async function pageTarget() {
  const { targetInfos } = await cdpCall("Target.getTargets");
  return (targetInfos ?? []).find((t) => t.type === "page");
}
async function pageSessionId() {
  if (internal.pageSession) return internal.pageSession;
  const t = await pageTarget(); if (!t) throw new Error("no page is open");
  const { sessionId } = await cdpCall("Target.attachToTarget", { targetId: t.targetId, flatten: true });
  cdp.internalSessions.add(sessionId); internal.pageSession = sessionId; internal.pageTargetId = t.targetId;
  return sessionId;
}

/**
 * One line from the agent to the MCP server: forward it, answer it here with an error, or close the connection. Only the listed
 * tools (tools/list is filtered on the way back). One JSON-RPC message per line only: a batch (an array) or anything unparsed
 * would carry a tools/call past these checks. D69: while a password is held (`hosts`), the hold is checked here as well as in
 * the server's hook decision, so a call sent straight to the socket from the agent's container is held to it too.
 */
export function bridgeLine(line, hosts) {
  let j; try { j = JSON.parse(line); } catch { return { close: true }; }
  if (j === null || typeof j !== "object" || Array.isArray(j)) return { close: true };
  if (j.method !== "tools/call") return { forward: true };
  const name = String(j.params?.name ?? "");
  if (!BROWSER_TOOLS.includes(name)) return { reply: { jsonrpc: "2.0", id: j.id ?? null, error: { code: -32601, message: "that browser tool is not available" } } };
  const n = name === "browser_navigate" ? navigateAllowed(j.params?.arguments) : { allow: true };
  if (!n.allow) return { reply: { jsonrpc: "2.0", id: j.id ?? null, error: { code: -32600, message: n.reason } } };
  const v = holdAllows(hosts, name, j.params?.arguments);
  return v.allow ? { forward: true } : { reply: { jsonrpc: "2.0", id: j.id ?? null, error: { code: -32600, message: v.reason } } };
}

/**
 * D129 rule 4: every tools/call line the bridge is sent (allowed or refused) adds one; never reset while the sidecar runs. The
 * server reads it (`calls`) against each turn's baseline, so a browser call taints the turn whatever the runtime reports.
 * A batch or unparsed line closes the connection (bridgeLine) and runs nothing, so it is not counted.
 */
export const browserCalls = { n: 0 };
export function countCall(line) {
  let j; try { j = JSON.parse(line); } catch { return; }
  if (j !== null && typeof j === "object" && !Array.isArray(j) && j.method === "tools/call") browserCalls.n++;
}

// ---- the MCP server, one process per connection on the shared socket ----
/** `sockPath` and `cli` are for tests only (a temp socket, a stand-in MCP server); the sidecar uses the defaults. */
export function startMcpBridge(sockPath = MCP_SOCK, cli = MCP_CLI) {
  let open = 0;
  rmSync(sockPath, { force: true });
  const srv = netServer((sock) => {
    if (open >= MAX_MCP) { sock.destroy(); return; }
    open++;
    const child = spawn(process.execPath, [cli, "--cdp-endpoint", `http://127.0.0.1:${PROXY}`, "--output-dir", DOWNLOADS], {
      stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH, HOME: "/tmp", DISPLAY },
    });
    let inBuf = "", outBuf = "";
    // Lines are handled one after another, in order: D67's checks ask the browser (async) before a call goes on.
    let chain = Promise.resolve();
    const scriptCalls = new Map(); // JSON-RPC id -> tool name, for the guard's look after a page script
    const handleLine = async (line) => {
      countCall(line);
      const v = bridgeLine(line, hold.hosts);
      if (v.close) { sock.destroy(); return; }
      if (v.reply) { sock.write(`${JSON.stringify(v.reply)}\n`); return; }
      let j; try { j = JSON.parse(line); } catch { sock.destroy(); return; }
      if (j.method === "tools/call") {
        const name = String(j.params?.name ?? "");
        const g = await guard.before(name, j.params?.arguments, guardPage);
        if (!g.allow) { sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: j.id ?? null, error: { code: -32600, message: g.reason } })}\n`); return; }
        if (j.id !== undefined) scriptCalls.set(j.id, name);
      }
      if (!sock.destroyed) child.stdin.write(`${line}\n`);
    };
    sock.on("data", (d) => {
      inBuf += d.toString();
      let nl; while ((nl = inBuf.indexOf("\n")) >= 0) {
        const line = inBuf.slice(0, nl); inBuf = inBuf.slice(nl + 1);
        if (line.trim() === "") continue;
        chain = chain.then(() => handleLine(line)).catch(() => sock.destroy());
      }
    });
    child.stdout.on("data", (d) => {
      outBuf += d.toString();
      let nl; while ((nl = outBuf.indexOf("\n")) >= 0) {
        let line = outBuf.slice(0, nl); outBuf = outBuf.slice(nl + 1);
        try {
          const j = JSON.parse(line);
          if (Array.isArray(j?.result?.tools)) { j.result.tools = j.result.tools.filter((t) => BROWSER_TOOLS.includes(t?.name)); line = JSON.stringify(j); }
          if (j && j.id !== undefined && scriptCalls.has(j.id)) { const name = scriptCalls.get(j.id); scriptCalls.delete(j.id); void guard.after(name, guardPage); }
        } catch { /* passed on as is */ }
        // D67 rule 2: a value vault_fill put in never reaches the agent, in any form, from any tool's answer.
        sock.write(`${guard.outLine(line)}\n`);
      }
    });
    const done = () => { child.kill("SIGTERM"); sock.destroy(); };
    let closed = false;
    const once = () => { if (closed) return; closed = true; open--; done(); };
    sock.on("close", once); sock.on("error", once); child.on("exit", once); child.on("error", once);
  });
  srv.listen(sockPath, () => chmodSync(sockPath, 0o600));
  return srv;
}

// ---- control socket, used by `ctl.mjs` (the server runs it with docker exec; no port) ----
const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { env: { ...process.env, DISPLAY }, encoding: "buffer", maxBuffer: 30 * 1024 * 1024, timeout: 15000 }, (e, out) => (e ? reject(e) : resolve(out))));
async function pageInfo() {
  try {
    const p = await pageTarget();
    return { running: true, host: p?.url ? hostOf(p.url) : null, title: p?.title ?? null };
  } catch { return { running: false, host: null, title: null }; }
}
const view = () => ({ ...control });
async function command(c) {
  switch (c.cmd) {
    case "state": { const a = isActive(); return { ...(await pageInfo()), held: hold.hosts !== null, control: view(), active: a.active, reason: a.reason, session: session.id, since: session.since, lastCommandAt: session.lastCmd || null }; }
    case "request": startIfIdle(); Object.assign(control, { pending: true, reason: String(c.reason ?? "").slice(0, 500) || null, note: null }); return view(); // D45: no reason from a tainted turn
    case "wait": {
      if (control.holder === "agent" && !control.pending) return view();
      const ms = Math.min(Math.max(Number(c.timeout) || 900, 1), 3600) * 1000;
      await new Promise((resolve) => { const t = setTimeout(resolve, ms); waiters.push(() => { clearTimeout(t); resolve(); }); });
      return view();
    }
    case "take": startIfIdle(); Object.assign(control, { holder: "human", since: Date.now(), pending: false }); return view();
    case "release": Object.assign(control, { holder: "agent", since: Date.now(), pending: false, note: String(c.note ?? "").slice(0, 1000) || null }); settle(); return view();
    case "hold": { const h = holdHosts(c.hosts); if (!h) return { error: "bad hosts" }; hold.hosts = h; await cacheHold.on(); return { held: true }; }
    // #568 hand-off: the server lists, reads in chunks and drops finished downloads (it has no mount of /browser).
    case "downloads": { const refused = refusedDownloads.splice(0); return { files: listSaved(SAVED).map((f) => { const url = downloads.urlOf(f.name); return url ? { ...f, url } : f; }), refused, maxBytes: downloads.maxBytes }; }
    // #633: the server's per-file cap and the URLs the owner allowed past it (one file each), sent whenever either changes.
    case "download_limits": return downloads.limits(c.maxBytes, c.allow);
    case "download_read": return readSaved(SAVED, c.name, c.offset, c.len);
    case "download_drop": { const r = dropSaved(SAVED, c.name); if (r.ok) downloads.released(c.name); return r; }
    case "calls": return { calls: browserCalls.n }; // D129: read by the server before gated tools and at turn end
    case "unhold": hold.hosts = null; await cacheHold.off(); return { held: false };
    case "cancel": Object.assign(control, { pending: false, reason: null }); settle(); return view();
    case "type": {
      if (control.holder !== "human") return { error: "take control first" };
      const text = String(c.text ?? "");
      if (!text || text.length > 10_000) return { error: "text required (at most 10000 characters)" };
      // Over this process's own CDP session (no xdotool in the image): the owner holds control, the agent cannot type.
      const sid = await pageSessionId();
      await cdpCall("Input.insertText", { text }, sid);
      if (c.submit) for (const type of ["keyDown", "keyUp"]) await cdpCall("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sid);
      return { ok: true };
    }
    case "fill": return fill(c);
    case "screenshot": {
      // A thumbnail (bundle ruling, 2026-12-06): only the server's three widths, as JPEG at quality 70; otherwise the full PNG.
      const w = [320, 480, 960].includes(c.width) ? c.width : 0;
      if (w) return { jpeg: (await run("import", ["-window", "root", "-resize", `${w}x`, "-quality", "70", "jpeg:-"])).toString("base64") };
      return { png: (await run("import", ["-window", "root", "png:-"])).toString("base64") };
    }
    case "restart":
      Object.assign(control, { holder: "agent", pending: false, reason: null, note: null }); settle();
      procs.get("chromium")?.kill("SIGTERM"); return { restarted: true };
    default: return { error: "unknown command" };
  }
}
// ---- vault_fill (D67): the server, never the model, puts a saved login into the open page ----
// Runs in an isolated world over this process's own CDP session, so the page's scripts can't fake location, the form's submit
// address or the value setter. The values are set with the native setter plus input/change events (no typing, so a page can't
// move the focus to another frame mid-way). The origin is checked again in the same call that sets each value.

async function fill(c) {
  if (control.holder === "human") return { error: "owner_holds" };
  const want = typeof c.origin === "string" ? c.origin : "";
  if (!/^https?:\/\/[^/]+$/.test(want)) return { error: "bad_origin" };
  const sid = await pageSessionId();
  const { frameTree } = await cdpCall("Page.getFrameTree", {}, sid);
  const frameId = frameTree?.frame?.id;
  const url = frameTree?.frame?.url ?? "";
  let origin = ""; try { origin = new URL(url).origin; } catch { /* no page */ }
  if (origin !== want) return { error: "origin_mismatch" };
  // D67 rule 1: never into a page of an origin the agent has scripted (a listener, worker or opener could catch the value).
  if (guard.scripted(origin)) return { error: "page_scripted" };
  const targetId = internal.pageTargetId, loaderId = frameTree?.frame?.loaderId;
  // From here on the values are blanked in every answer, even if the fill fails half-way.
  guard.filled(targetId, loaderId, String(c.secret ?? ""), String(c.account ?? ""));
  const { executionContextId } = await cdpCall("Page.createIsolatedWorld", { frameId, worldName: "orcie-fill" }, sid);
  const r = await cdpCall("Runtime.callFunctionOn", { functionDeclaration: FILL_FN, executionContextId, returnByValue: true,
    arguments: [{ value: want }, { value: String(c.account ?? "") }, { value: String(c.secret ?? "") }] }, sid);
  const v = r?.result?.value;
  return typeof v === "object" && v !== null ? (v.ok ? { filled: true, password: v.password === true, account: v.account === true } : { error: String(v.error ?? "failed") }) : { error: "failed" };
}

/** `ctlPath` is for tests only; the sidecar uses the default. */
export function startControl(ctlPath = CTL_SOCK) {
  rmSync(ctlPath, { force: true });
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
  srv.listen(ctlPath, () => chmodSync(ctlPath, 0o600));
  return srv;
}

/** D58(d): the only value the sidecar's own AppArmor label may have before anything starts. */
export const REQUIRED_PROFILE = "orcie-browser (enforce)";
/** True only for exactly REQUIRED_PROFILE; the kernel ends the value with a newline (some with a NUL), nothing else is trimmed. */
export const profileOk = (raw) => typeof raw === "string" && raw.replace(/\0?\n?$/, "") === REQUIRED_PROFILE;
/**
 * D121: this process's own hardening, from /proc/self/status: a seccomp filter (2), no-new-privileges (1) and no effective
 * capability. Checked on every OS; on Windows (Docker Desktop's WSL 2 engine has no AppArmor) it is the whole first layer.
 */
export const statusOk = (raw) => {
  if (typeof raw !== "string") return false;
  const f = (k) => new RegExp(`^${k}:\\s*(\\S+)\\s*$`, "m").exec(raw)?.[1];
  return f("Seccomp") === "2" && f("NoNewPrivs") === "1" && /^0+$/.test(f("CapEff") ?? "x");
};

/**
 * #635: `docker stop` sends SIGTERM. Chromium is closed over CDP first (Browser.close writes cookies and the session to the
 * profile), and waited for, at most 8 s (the server's stop allows 10); only then the rest stop and this process exits. Before,
 * it exited at once and the container went with Chromium still running, so the latest cookies of a sign-in were lost.
 */
async function shutdown() {
  const chromium = cdp.proc;
  if (chromium && chromium.exitCode === null) {
    chromium.removeAllListeners("exit"); // closing for good: no restart
    const gone = new Promise((r) => chromium.once("exit", r));
    await cdpCall("Browser.close").catch(() => chromium.kill("SIGTERM"));
    await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))]);
  }
  for (const p of procs.values()) if (p.exitCode === null) p.kill("SIGTERM");
  process.exit(0);
}

async function main() {
  // D58(d), first layer (QA on #96): read this process's own label and stop before Xvfb, x11vnc or Chromium start unless it is
  // the orcie-browser profile in enforce mode. An engine that dropped --security-opt apparmor= (docker-in-docker, an engine that
  // came back without AppArmor) gets a sidecar that exits at once, so nothing here ever runs unconfined. The server's read of
  // /proc/1/attr/current after the start stays as the second layer.
  let status = "";
  try { status = readFileSync("/proc/self/status", "utf8"); } catch { /* unreadable: refused below */ }
  if (!statusOk(status)) {
    console.error("refusing to start: no seccomp filter, no no-new-privileges, or a capability left (wrong_profile, D121)");
    process.exit(78);
  }
  // ORCIE_BROWSER_APPARMOR=0 only where the engine has no AppArmor (Windows); the server still reads the same checks from outside.
  if (process.env.ORCIE_BROWSER_APPARMOR !== "0") {
    let label = "";
    try { label = readFileSync("/proc/self/attr/current", "utf8"); } catch { /* unreadable: refused below */ }
    if (!profileOk(label)) {
      console.error("refusing to start: not under the orcie-browser AppArmor profile (wrong_profile, D58)");
      process.exit(78);
    }
  }
  rmSync(SAVED_TMP, { recursive: true, force: true }); // partials of a previous run
  for (const d of [PROFILE, DOWNLOADS, SAVED, SAVED_TMP]) mkdirSync(d, { recursive: true, mode: 0o700 });
  supervise("xvfb", "Xvfb", [DISPLAY, "-nolisten", "tcp", "-screen", "0", "1280x800x24", "-noreset"]);
  for (let i = 0; i < 50 && !existsSync("/tmp/.X11-unix/X99"); i++) await new Promise((r) => setTimeout(r, 100));
  // VNC on a Unix socket only (no TCP port: -rfbport 0, -rfbportv6 -1), read by vncpipe.mjs over `docker exec` for the live view
  // (B3). Not -localhost: with it x11vnc drops every Unix-socket client, which has no IP address.
  // No JPEG reaches the page (QA on #64: noVNC draws JPEG rects as data: images, which the CSP img-src 'self' blocks), but not by
  // a flag here: x11vnc 0.9.16 has no -nojpeg. It hands that flag to libvncserver, which refuses it, and x11vnc exits. The server's
  // RfbClientFilter keeps only the contract's RFB_ALLOWED_ENCODINGS in the page's SetEncodings (no Tight, no JPEG), so x11vnc
  // never picks an encoding that sends JPEG. The B3b ci:docker check shows this through the real image, with a negative probe.
  rmSync(VNC_SOCK, { force: true });
  supervise("x11vnc", "x11vnc", ["-display", DISPLAY, "-forever", "-shared", "-nopw", "-rfbport", "0", "-rfbportv6", "-1", "-noipv6", "-unixsock", VNC_SOCK, "-quiet"]);
  // Owner-only, as QA asked: x11vnc makes the socket 0755 and again after each restart, so keep it at 0600.
  setInterval(() => { try { if ((statSync(VNC_SOCK).mode & 0o777) !== 0o600) chmodSync(VNC_SOCK, 0o600); } catch { /* not there yet */ } }, 500).unref();
  startChromium();
  startProxy();
  startMcpBridge();
  startControl();
  process.once("SIGTERM", () => { void shutdown(); });
}

if (process.argv[1]?.endsWith("main.mjs")) void main();
