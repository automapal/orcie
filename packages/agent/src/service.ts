import { createServer, type IncomingMessage, type Server } from "node:http";
import { timingSafeEqual, createHash, randomBytes } from "node:crypto";
import { DownloadRefused, clearDownloads, FETCH_MAX_BYTES, openShared, writeDownloadStream, decodeDownloadName, writeFetched } from "./files.js";
import { SKILL_TOOL, skillCallAllowed, validModel, validSession, validSkills, validSystem, type Runner } from "./claude.js";
import { type ConnectorTools, connectorListing, connectorToolNames, validConnectorTools } from "./connectors.js";
import { GEMINI_SKILL_TOOL, geminiSkillCallAllowed } from "./gemini.js";
import { createModelTunnel } from "./model-tunnel.js";
import type { ProcId } from "./sweep.js";
import { HOST, REFUSAL, entryNames, plainRepoPath } from "./git-credential.js";

/** The server's id for this container's start (docker-runtime's readiness wait); only shapes like a hex id are echoed. */
const RUN_ID = /^[a-f0-9]{16,64}$/.test(process.env["ORCIE_RUN_ID"] ?? "") ? process.env["ORCIE_RUN_ID"] : undefined;

const MAX_BODY = 1024 * 1024;
/** How long the hook waits for the server's decision before it is refused (below the hook's own 5 s limit). */
const DECIDE_TIMEOUT_MS = 4000;
/**
 * What the server is told about a call: for a web or browser call, only the https host it would reach (no URL: a URL never
 * leaves the container in a turn line, its path and query can hold anything); for every other tool, nothing but its name, so
 * file contents never travel either.
 */
function decisionInput(tool: string, input: unknown): Record<string, unknown> | null {
  if (tool !== "WebFetch" && !tool.startsWith("mcp__browser__")) return null;
  const o = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const raw = o["url"] ?? o["uri"] ?? o["href"];
  if (raw === undefined) return {}; // a browser step on the page already open
  try {
    const u = new URL(String(raw));
    return { host: u.protocol === "https:" && u.username === "" && u.password === "" && u.hostname ? u.hostname.toLowerCase() : null };
  } catch { return { host: null }; }
}
/** D66: how long git's credential helper waits for the server's answer. */
const CREDENTIAL_TIMEOUT_MS = 10_000;
const CODE_HOST = HOST; // #1017: host[:port] or IPv4, as the contract
const MAX_TURNS = 4;
const MAX_QUEUED = 64; // turns waiting for a free slot; beyond this the service says busy
const MAX_TOOL_BYTES = 64 * 1024;
const TOOL_TIMEOUT_MS = 120_000;
/** D61: a turn's stream sends this every PING_MS, so a long quiet stretch (a test run, a CI wait) never looks like a dead turn. */
export const PING_MS = 30_000;
const PING_LINE = `${JSON.stringify({ type: "ping" })}\n`;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time token check (ARCHITECTURE section 7). */
export function tokenMatches(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  return timingSafeEqual(digest(m?.[1] ?? ""), digest(token)) && m !== null;
}

function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string | undefined> {
  return new Promise((resolve) => {
    let size = 0; const parts: Buffer[] = [];
    req.on("data", (d: Buffer) => { size += d.length; if (size > max) { resolve(undefined); req.destroy(); } else parts.push(d); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });
}

/** The agent service: health without a token, everything else needs the agent token. */
/**
 * `port` turns on the hook endpoints (/decide, /posttool) and passes the hook its per-turn token. `sweep` runs at the end of every
 * turn with the pids of the CLIs still running (D39 rule 4); main.ts gives it only inside the container.
 */
/** The hook's tool rule is the runner's own (`runner.decide`); there is no default. */
/** Images in a turn (D63): at most 4 inline images of the four shown kinds, each at most 5 MB, as base64. */
export const TURN_IMAGES_MAX = 4;
export const TURN_IMAGE_BYTES = 5 * 1024 * 1024;
const TURN_MAX_BODY = MAX_BODY + Math.ceil((TURN_IMAGES_MAX * TURN_IMAGE_BYTES * 4) / 3) + 4096;
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
type TurnImage = { id: string; contentType: string; bytes: Buffer };
function turnImages(v: unknown): TurnImage[] | "bad" {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > TURN_IMAGES_MAX) return "bad";
  const out: TurnImage[] = [];
  for (const x of v as unknown[]) {
    const o = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
    if (typeof o["id"] !== "string" || !/^f_[A-Za-z0-9_-]{22}$/.test(o["id"])) return "bad";
    if (typeof o["contentType"] !== "string" || !(o["contentType"] in IMAGE_EXT)) return "bad";
    if (typeof o["data"] !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(o["data"])) return "bad";
    const bytes = Buffer.from(o["data"], "base64");
    if (bytes.length === 0 || bytes.length > TURN_IMAGE_BYTES) return "bad";
    out.push({ id: o["id"], contentType: o["contentType"], bytes });
  }
  return out;
}
/** Written into the agent's own storage, named by id only (never the sender's file name). */
function saveImages(dir: string, images: TurnImage[]): string[] {
  // Through the same checks as fetch_file (D63): never through a linked folder or file.
  return images.map((im) => writeFetched(dir, im.id, `image.${IMAGE_EXT[im.contentType]}`, im.bytes));
}

/**
 * D69: what the service needs to empty the container at a vault_get (sweep.ts; main.ts gives it only inside the container).
 * `snapshot`: the CLI and its descendants now, by pid and start time. `kill`: kills everything but those; true when none is left.
 */
/** D69: the last line of a turn whose CLI was killed because another turn of the agent got a password (vault_get). */
export const STOPPED_BY_VAULT = { type: "error", code: "stopped_vault", message: "stopped: another turn signed in with a password" } as const;

export interface VaultKill { snapshot(cliPid: number): ProcId[]; kill(keep: ProcId[]): Promise<boolean> }

export function createAgentService(opts: { token: string; runner: Runner; /** D150: other runtimes by their /turn `runtime` name (e.g. `dsh`); the default runner answers when none is named. */ runners?: Record<string, Runner>; filesDir?: string; downloadsDir?: string; storageRoot?: string; toolUrl?: string; toolTimeoutMs?: number; maxTurns?: number; maxQueued?: number; pingMs?: number; port?: number; sweep?: (keep: number[]) => void; vaultKill?: VaultKill }): Server {
  if (opts.token.length < 16) throw new Error("agent token too short");
  if (typeof opts.runner.decide !== "function") throw new Error("the runner has no tool rule");
  for (const r of Object.values(opts.runners ?? {})) if (typeof r.decide !== "function") throw new Error("a runner has no tool rule");
  /** D150: an absent runtime is the default runner; a named one must exist (an unknown name is refused, never the default). */
  const runnerFor = (runtime: unknown): Runner | undefined => {
    if (runtime === undefined) return opts.runner;
    if (typeof runtime !== "string" || opts.runners === undefined) return undefined;
    return Object.prototype.hasOwnProperty.call(opts.runners, runtime) ? opts.runners[runtime] : undefined;
  };
  let active = 0;
  const maxTurns = opts.maxTurns ?? MAX_TURNS, maxQueued = opts.maxQueued ?? MAX_QUEUED;
  // Turns beyond the running limit wait their turn in arrival order instead of being refused (F6); a caller that goes away leaves the queue.
  const queue: Array<() => void> = [];
  const release = () => { active--; const next = queue.shift(); if (next) { active++; next(); } };
  // Tool calls: the MCP process in this container posts a call here with its per-turn token; the call goes out on that turn's
  // stream, the server runs it and posts the answer back to /toolresult (agent token). No listener on the host is needed.
  // #642 slice 2: `connectors` is what the turn's connector bridges may list and call (none in a held turn).
  const turns = new Map<string, { emit: (line: object) => void; pending: Set<string>; hookToken: string; connectors: ConnectorTools; connectorNames: ReadonlySet<string> }>();
  const pending = new Map<string, { resolve: (r: { ok: boolean; result?: unknown; error?: string }) => void }>();
  // Hook calls (D39): per-turn hook token -> the turn's web switch and the tool calls the hook allowed that have not finished.
  // A call finishes at the first of its PostToolUse, its tool_result in the stream, or the end of the turn's CLI.
  // ask: set when the server decides this turn's calls (D37): the question goes out on the turn's own stream and the answer
  // comes back on /decideresult. Unset (an older caller, or the D39 hook test driving /turn itself): the local rule alone.
  const hookTurns = new Map<string, { web: boolean; browser: boolean; relaxed: boolean; limited: boolean; skills: readonly string[]; connectors: ReadonlySet<string>; inFlight: Set<string>; decide: Runner["decide"]; ask?: (tool: string, input: unknown) => Promise<{ allow: boolean; reason?: string }>; credential?: (host: string, path?: string) => Promise<{ username: string; password: string } | { refused: string; entries?: string[] } | undefined> }>();
  // D66: code-host credentials asked by git's credential helper, by request id, until /credentialresult or the turn ends.
  const credentials = new Map<string, (c: { username: string; password: string } | { refused: string; entries?: string[] } | undefined) => void>();
  const decisions = new Map<string, (d: { allow: boolean; reason?: string }) => void>();
  const cliPids = new Map<string, number>(); // hook token -> the turn's CLI pid, spared by the sweep while the turn runs
  // D69: hook token -> the CLI and the processes it was started with, recorded at the turn's first hook call (before any tool ran).
  const startup = new Map<string, ProcId[]>();
  // D69: hook tokens of turns whose CLI another turn's vault_get killed; such a turn ends with STOPPED_BY_VAULT, not a bare exit code.
  const stoppedByVault = new Set<string>();
  const recordStartup = (hookToken: string) => {
    const pid = cliPids.get(hookToken);
    if (!opts.vaultKill || startup.has(hookToken) || pid === undefined) return;
    try { startup.set(hookToken, opts.vaultKill.snapshot(pid)); } catch { /* none recorded: a vault_get is then refused */ }
  };
  const tunnel = createModelTunnel(); // D46: model calls go out over the turn's stream; the container holds no credential
  return createServer(async (req, res) => {
    const json = (code: number, body: object) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify(body)); };
    const path = (req.url ?? "").split("?")[0];
    // `run`: the id the server gave this container's start (ORCIE_RUN_ID), so its readiness wait knows the answer is from the
    // container it just started and not a leftover on the same port (QA on B). Not a secret.
    // C3/D81: what this image can do, asked BEFORE any prompt is sent. An older image has no such route (404), so the server
    // never sends a restricted prompt to it. `restricted` is true only for a runner that really switches its tools off.
    if (req.method === "GET" && path === "/capabilities") {
      // D150: the caller may name the runtime it will use (`?runtime=dsh`); without one the default runner answers.
      const runtime = new URL(req.url ?? "/", "http://x").searchParams.get("runtime") ?? undefined;
      return json(200, { restricted: runnerFor(runtime)?.restricted === true });
    }
    if (req.method === "GET" && path === "/health") return json(200, { ok: true, ...(RUN_ID ? { run: RUN_ID } : {}) });
    // D46: the CLI's model calls, with the turn's model key (checked inside); /modelbody and /modelresponse need the agent token.
    const mm = /^\/model\/([a-z]+)(\/.*)$/.exec(path ?? "");
    if (mm && opts.port !== undefined) return tunnel.request(req, res, mm[1]!, (req.url ?? "").slice(`/model/${mm[1]}`.length));
    if (req.method === "POST" && path === "/tool") {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
      const turn = m ? turns.get(m[1]!) : undefined;
      if (!turn) return json(401, { error: "unauthorized" });
      const raw = await readBody(req, MAX_TOOL_BYTES);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      // An `mcp__` name is a connector tool: only the turn's own ticked ones (the orcie pattern would match them too).
      const n = b["name"];
      if (typeof n !== "string" || !(n.startsWith("mcp__") ? turn.connectorNames.has(n) : /^[a-z_]{1,40}$/.test(n))) return json(400, { error: "bad request" });
      const id = randomBytes(12).toString("hex");
      const answer = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, error: "tool timed out" }), opts.toolTimeoutMs ?? TOOL_TIMEOUT_MS);
        pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); } });
      });
      turn.pending.add(id);
      turn.emit({ type: "toolcall", id, name: b["name"], args: b["args"] ?? {} });
      const r = await answer;
      pending.delete(id); turn.pending.delete(id);
      // D69: before the secret goes to the CLI, nothing started in this container may be left to read it: everything but the
      // CLI and what it was started with is killed. If that can't be done, or the turn has no record of them, nothing is returned.
      if (b["name"] === "vault_get" && r.ok && opts.vaultKill) {
        const keep = startup.get(turn.hookToken);
        if (keep !== undefined && keep.length > 0) for (const tok of cliPids.keys()) if (tok !== turn.hookToken) stoppedByVault.add(tok);
        const killed = keep !== undefined && keep.length > 0 && await opts.vaultKill.kill(keep).catch(() => false);
        if (!killed || !turns.has(m![1]!)) return json(200, { ok: false, error: "refused: the container could not be cleared for the password; nothing was handed out" });
      }
      return json(200, r);
    }
    // #642 slice 2: a connector bridge's tools/list, with the turn's tool token: that server's ticked tools and their schemas.
    if (req.method === "POST" && path === "/connector-tools") {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
      const turn = m ? turns.get(m[1]!) : undefined;
      if (!turn) return json(401, { error: "unauthorized" });
      const raw = await readBody(req, 4096);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      if (typeof b["server"] !== "string") return json(400, { error: "bad request" });
      return json(200, { tools: connectorListing(turn.connectors, b["server"]) });
    }
    // D66: git's credential helper (bin/git-credential-orcie) with the turn's hook token: the server decides on the turn's stream.
    // Only while a turn runs, and only for that turn's agent (this container); the answer goes back to git, never into the turn.
    if (req.method === "POST" && path === "/credential") {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
      const ht = m ? hookTurns.get(m[1]!) : undefined;
      if (!ht?.credential) return json(401, { error: "unauthorized" });
      const raw = await readBody(req, 4096);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      const host = typeof b["host"] === "string" ? b["host"].toLowerCase() : "";
      if (host.length > 253 || !CODE_HOST.test(host)) return json(400, { error: "bad request" });
      // #1704: the repository path, when git sent one (credential.useHttpPath), so the server can choose among several tokens.
      const p = b["path"];
      if (p !== undefined && !plainRepoPath(p)) return json(400, { error: "bad request" });
      const c = await ht.credential(host, p);
      // #1017: a refusal's code (never a secret) goes to the helper, which tells git why, so the turn can say it.
      if (c && "password" in c) return json(200, c);
      return json(404, { error: "no credential for this host", ...(c ? { reason: c.refused, ...(c.entries ? { entries: c.entries } : {}) } : {}) });
    }
    if (req.method === "POST" && (path === "/decide" || path === "/posttool")) {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
      const ht = m ? hookTurns.get(m[1]!) : undefined;
      if (!ht) return json(401, { error: "unauthorized" });
      const raw = await readBody(req, MAX_BODY);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      const id = typeof b["id"] === "string" && b["id"].length <= 200 ? b["id"] : undefined;
      recordStartup(m![1]!); // the first hook call of the turn comes before its first tool runs
      if (path === "/posttool") { if (id) ht.inFlight.delete(id); return json(200, { ok: true }); }
      if (typeof b["tool"] !== "string") return json(400, { error: "bad request" });
      if (!ht.decide(b["tool"], ht.web, ht.browser, ht.relaxed, ht.limited, ht.skills.length > 0, ht.connectors)) return json(200, { allow: false, reason: `${b["tool"].slice(0, 80)} is not allowed for this agent` });
      // #642: the CLI offers its own bundled skills too; only the turn's own (orcie-skills:<name>) may load.
      if (b["tool"] === SKILL_TOOL && !skillCallAllowed(b["input"], ht.skills)) return json(200, { allow: false, reason: "only the skills the owner gave this agent may be loaded" });
      // #855: Gemini's loader, likewise (its bundled skills are not the owner's).
      if (b["tool"] === GEMINI_SKILL_TOOL && !geminiSkillCallAllowed(b["input"], ht.skills)) return json(200, { allow: false, reason: "only the skills the owner gave this agent may be loaded" });
      if (ht.ask) {
        const d = await ht.ask(b["tool"], decisionInput(b["tool"], b["input"]));
        if (!d.allow) return json(200, { allow: false, reason: (d.reason ?? "refused by the platform").slice(0, 300) });
      }
      if (id) ht.inFlight.add(id);
      return json(200, { allow: true });
    }
    if (!tokenMatches(req.headers.authorization, opts.token)) return json(401, { error: "unauthorized" });
    const mb = /^\/model(body|response)\/([0-9a-f]{24})$/.exec(path ?? "");
    if (mb && req.method === "GET" && mb[1] === "body") return tunnel.body(mb[2]!, res);
    if (mb && req.method === "POST" && mb[1] === "response") return tunnel.answer(mb[2]!, req, res);
    // D63: a file the server fetched for the agent (fetch_file) and one the agent shares (share_file). Agent token only.
    const fin = /^\/files\/in\/(f_[A-Za-z0-9_-]{22})$/.exec(path ?? "");
    if (fin && req.method === "PUT") {
      const parts: Buffer[] = []; let size = 0; let over = false;
      for await (const c of req as AsyncIterable<Buffer>) { size += c.length; if (size > FETCH_MAX_BYTES) { over = true; break; } parts.push(c); }
      if (over) { req.destroy(); return json(413, { error: "the file is over 25 MB" }); }
      const name = new URL(req.url ?? "/", "http://x").searchParams.get("name") ?? "file";
      try { return json(200, { path: writeFetched(opts.filesDir ?? "/data/files", fin[1]!, name, Buffer.concat(parts)) }); }
      catch (e) { return json(409, { error: e instanceof Error ? e.message.slice(0, 200) : "the file could not be saved" }); }
    }
    // #568: a browser download the server pulled from the sidecar. The cap comes with the request; the quota is the volume's.
    const dl = /^\/downloads\/([^/]{1,2000})$/.exec(path ?? "");
    if (dl && req.method === "PUT") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      // #633: no fixed ceiling here. The server bounds the cap by the browser disk, and the volume's free space stops it on every write.
      const cap = Number(q.get("max"));
      if (!Number.isSafeInteger(cap) || cap <= 0) return json(400, { error: "no cap given" });
      // A refusal is answered first and the connection closed after it, so the sender reads the code.
      const refuse = (code: number, body: object) => { res.once("finish", () => req.destroy()); res.setHeader("Connection", "close"); return json(code, body); };
      const len = Number(req.headers["content-length"]);
      try {
        const r = await writeDownloadStream(opts.downloadsDir ?? "/data/downloads", decodeDownloadName(dl[1]!), req as AsyncIterable<Buffer>, cap, undefined, Number.isFinite(len) ? len : undefined);
        return json(200, { path: r.path });
      } catch (e) {
        if (e instanceof DownloadRefused) return refuse(e.status, { code: e.code, error: e.message });
        return json(500, { error: e instanceof Error ? e.message.slice(0, 200) : "the download could not be saved" });
      }
    }
    if (path === "/downloads" && req.method === "DELETE") {
      try { return json(200, { removed: clearDownloads(opts.downloadsDir ?? "/data/downloads") }); }
      catch (e) { return json(500, { error: e instanceof Error ? e.message.slice(0, 200) : "the downloads could not be cleared" }); }
    }
    if (path === "/files/out" && req.method === "GET") {
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const max = Math.min(Number(q.get("max")) || FETCH_MAX_BYTES, FETCH_MAX_BYTES);
      let f: ReturnType<typeof openShared>;
      try { f = openShared(opts.storageRoot ?? "/data", q.get("path") ?? "", max); }
      catch (e) { const st = (e as { status?: number }).status; return json(st === 403 || st === 413 ? st : 404, { error: e instanceof Error ? e.message.slice(0, 200) : "no such file" }); }
      // QA on D63: never hand out a file holding a token of this service: the agent token, a turn's tool or hook token, or a
      // turn's model key. The server checks the agent token and vault secrets again on its side.
      const parts: Buffer[] = [];
      for await (const c of f.stream as AsyncIterable<Buffer>) parts.push(c);
      const bytes = Buffer.concat(parts);
      const live = [opts.token, ...turns.keys(), ...hookTurns.keys(), ...tunnel.keys()];
      if (live.some((t) => t.length >= 16 && bytes.includes(t))) return json(403, { error: "the file holds a platform token; it can't be shared" });
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), "X-Orcie-File-Name": encodeURIComponent(f.name), "Cache-Control": "no-store" });
      res.end(bytes);
      return;
    }
    if (req.method === "POST" && path === "/credentialresult") {
      const raw = await readBody(req, MAX_TOOL_BYTES);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      const settle = typeof b["id"] === "string" ? credentials.get(b["id"]) : undefined;
      if (!settle) return json(404, { error: "no such request" });
      const ok = typeof b["username"] === "string" && typeof b["password"] === "string" && b["username"].length <= 512 && b["password"].length > 0 && b["password"].length <= 4096 && !/[\0\r\n]/.test(b["username"] + b["password"]);
      const refused = typeof b["refused"] === "string" && REFUSAL.test(b["refused"]) ? b["refused"] : undefined;
      // #1264: an "ambiguous" refusal names the tied entries (service names only; anything else is dropped).
      const entries = refused === "ambiguous" ? entryNames(b["entries"]) : undefined;
      settle(ok ? { username: b["username"] as string, password: b["password"] as string } : refused ? { refused, ...(entries ? { entries } : {}) } : undefined);
      return json(200, { ok: true });
    }
    if (req.method === "POST" && path === "/decideresult") {
      const raw = await readBody(req, MAX_TOOL_BYTES);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      const settle = typeof b["id"] === "string" ? decisions.get(b["id"]) : undefined;
      if (!settle) return json(404, { error: "no such decision" });
      settle(b["allow"] === true ? { allow: true } : { allow: false, ...(typeof b["reason"] === "string" ? { reason: b["reason"].slice(0, 300) } : {}) });
      return json(200, { ok: true });
    }
    if (req.method === "POST" && path === "/toolresult") {
      const raw = await readBody(req, MAX_TOOL_BYTES);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      const p = typeof b["id"] === "string" ? pending.get(b["id"]) : undefined;
      if (!p) return json(404, { error: "no such call" });
      const result = typeof b["result"] === "string" ? b["result"].slice(0, MAX_TOOL_BYTES) : b["result"];
      p.resolve(b["ok"] === true ? { ok: true, result } : { ok: false, error: typeof b["error"] === "string" ? b["error"].slice(0, 500) : "tool failed" });
      return json(200, { ok: true });
    }
    if (!(req.method === "POST" && path === "/turn")) return json(404, { error: "not found" });
    if (!/^application\/json(;|$)/i.test(req.headers["content-type"] ?? "")) return json(415, { error: "json only" });
    const raw = await readBody(req, TURN_MAX_BODY); // images ride in the turn (D63), so a turn may be larger than a tool call
    if (raw === undefined) return json(413, { error: "too large" });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json(400, { error: "bad json" }); }
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    if (typeof b["prompt"] !== "string" || b["prompt"] === "" || !validModel(b["model"]) || (b["sessionId"] !== undefined && !validSession(b["sessionId"])) || (b["system"] !== undefined && !validSystem(b["system"])) || (b["web"] !== undefined && typeof b["web"] !== "boolean") || (b["browser"] !== undefined && typeof b["browser"] !== "boolean") || (b["serverDecides"] !== undefined && typeof b["serverDecides"] !== "boolean") || (b["restricted"] !== undefined && typeof b["restricted"] !== "boolean") || (b["relaxed"] !== undefined && typeof b["relaxed"] !== "boolean") || (b["limited"] !== undefined && typeof b["limited"] !== "boolean") || (b["skills"] !== undefined && !validSkills(b["skills"])) || (b["connectorTools"] !== undefined && !validConnectorTools(b["connectorTools"])) || (b["runtime"] !== undefined && (typeof b["runtime"] !== "string" || !/^[a-z][a-z0-9_-]{0,15}$/.test(b["runtime"]))) || (b["restricted"] === true && ((Array.isArray(b["skills"]) && b["skills"].length > 0) || (Array.isArray(b["connectorTools"]) && b["connectorTools"].length > 0) || b["relaxed"] === true || b["sessionId"] !== undefined || b["web"] === true || b["browser"] === true || (Array.isArray(b["images"]) && b["images"].length > 0)))) return json(400, { error: "bad request" });
    // D150: the runtime named on the turn selects its runner (e.g. `dsh` for a DeepSeek agent); without one, the default runner.
    const runner = runnerFor(b["runtime"]);
    if (runner === undefined) return json(400, { error: "unknown runtime" });
    // A restricted turn only runs on a runner that really switches its tools off; otherwise it is refused before any stream starts.
    const restricted = b["restricted"] === true;
    if (restricted && runner.restricted !== true) return json(400, { error: "restricted turns are not supported by this runner" });
    const images = turnImages(b["images"]);
    if (images === "bad") return json(400, { error: "bad request" });
    const ac = new AbortController();
    let gone = false;
    res.on("close", () => { gone = true; if (!res.writableEnded) ac.abort(); }); // the caller went away or pressed stop
    if (active >= maxTurns && queue.length >= maxQueued) return json(429, { error: "busy" });
    // D61: the answer starts at once and a ping line goes out every PING_MS until it ends, also while the turn waits for a
    // slot, so the server's idle limit only ever ends a stream that has really stopped.
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...(restricted ? { "X-Orcie-Restricted": "1" } : {}) });
    const ping = setInterval(() => { if (!res.writableEnded) res.write(PING_LINE); }, opts.pingMs ?? PING_MS);
    res.on("close", () => clearInterval(ping));
    if (active >= maxTurns) {
      let handedOver = false; // release() gave this turn a slot
      await new Promise<void>((go) => {
        const slot = () => { handedOver = true; go(); };
        queue.push(slot);
        res.on("close", () => { const i = queue.indexOf(slot); if (i >= 0) { queue.splice(i, 1); go(); } });
      });
      if (gone) { clearInterval(ping); if (handedOver) release(); res.end(); return; } // left while waiting: give a handed-over slot straight back
    } else active++;
    const turnToken = randomBytes(24).toString("hex");
    const hookToken = randomBytes(24).toString("hex"); // separate from the tool token: the hook can ask for decisions, not run tools
    const connectorTools = (b["connectorTools"] as ConnectorTools | undefined) ?? [];
    // As claudeArgs: a held turn gets no connector bridges. #642 slice 4: not on a runner that only un-limited providers reach.
    const held = b["limited"] === true && b["relaxed"] !== true && runner.connectorsWhenLimited !== true;
    const offeredConnectors = held ? [] : connectorTools;
    const mine = { emit: (line: object) => { if (!res.writableEnded) res.write(`${JSON.stringify(line)}\n`); }, pending: new Set<string>(), hookToken, connectors: offeredConnectors, connectorNames: new Set(connectorToolNames(offeredConnectors)) };
    turns.set(turnToken, mine);
    const asked = new Set<string>(); // this turn's open decisions, refused when the turn ends
    const ask = (tool: string, input: unknown) => new Promise<{ allow: boolean; reason?: string }>((resolve) => {
      const rid = randomBytes(12).toString("hex");
      const timer = setTimeout(() => { decisions.delete(rid); asked.delete(rid); resolve({ allow: false, reason: "the platform did not decide in time" }); }, DECIDE_TIMEOUT_MS);
      decisions.set(rid, (d) => { clearTimeout(timer); decisions.delete(rid); asked.delete(rid); resolve(d); });
      asked.add(rid);
      mine.emit({ type: "decide", id: rid, tool, input });
    });
    const askedCredentials = new Set<string>();
    const credential = (host: string, path?: string) => new Promise<{ username: string; password: string } | { refused: string; entries?: string[] } | undefined>((resolve) => {
      const rid = randomBytes(12).toString("hex");
      const timer = setTimeout(() => { credentials.delete(rid); askedCredentials.delete(rid); resolve(undefined); }, CREDENTIAL_TIMEOUT_MS);
      credentials.set(rid, (c) => { clearTimeout(timer); credentials.delete(rid); askedCredentials.delete(rid); resolve(c); });
      askedCredentials.add(rid);
      mine.emit({ type: "credential", id: rid, host, ...(path === undefined ? {} : { path }) });
    });
    const ht = { web: b["web"] === true, browser: b["web"] === true && b["browser"] === true, relaxed: b["relaxed"] === true, limited: b["limited"] === true, skills: (b["skills"] as readonly string[] | undefined) ?? [], connectors: mine.connectorNames, inFlight: new Set<string>(), decide: runner.decide, ...(b["serverDecides"] === true ? { ask, credential } : {}) };
    hookTurns.set(hookToken, ht);
    const modelKey = opts.port !== undefined ? tunnel.open(mine.emit) : undefined;
    const modelAccess = modelKey ? { root: `http://127.0.0.1:${opts.port}/model`, key: modelKey } : undefined;
    const hook = opts.port !== undefined ? { port: opts.port, token: hookToken, onPid: (pid: number) => { cliPids.set(hookToken, pid); }, onToolResult: (id: string) => { ht.inFlight.delete(id); } } : undefined;
    try {
      const tools = opts.toolUrl ? { url: opts.toolUrl, token: turnToken } : undefined;
      const imagePaths = images.length > 0 ? saveImages(opts.filesDir ?? "/data/files", images) : [];
      for await (const line of runner({ prompt: b["prompt"], model: b["model"], ...(imagePaths.length > 0 ? { images: imagePaths } : {}), sessionId: b["sessionId"] as string | undefined, tools, ...(b["system"] !== undefined ? { system: b["system"] as string } : {}), web: b["web"] === true, browser: ht.browser, ...(b["restricted"] === true ? { restricted: true } : {}), ...(ht.relaxed ? { relaxed: true } : {}), ...(ht.limited ? { limited: true } : {}), ...(ht.skills.length ? { skills: ht.skills } : {}), ...(connectorTools.length ? { connectorTools } : {}), ...(hook ? { hook } : {}), ...(modelAccess ? { modelAccess } : {}) }, ac.signal)) {
        if (stoppedByVault.has(hookToken) && (line as { type?: unknown }).type === "error") break; // its CLI was killed: said below
        res.write(`${JSON.stringify(line)}\n`);
      }
      if (stoppedByVault.has(hookToken)) res.write(`${JSON.stringify(STOPPED_BY_VAULT)}\n`);
    } catch (e) {
      res.write(`${JSON.stringify(stoppedByVault.has(hookToken) ? STOPPED_BY_VAULT : { type: "error", message: e instanceof Error ? e.message.slice(0, 300) : "turn failed" })}\n`);
    } finally {
      stoppedByVault.delete(hookToken);
      turns.delete(turnToken);
      if (modelKey) tunnel.close(modelKey);
      hookTurns.delete(hookToken); cliPids.delete(hookToken); startup.delete(hookToken); // the CLI has exited: its calls count as finished
      if (opts.sweep) { try { opts.sweep([...cliPids.values()]); } catch { /* a failed sweep must not break the reply */ } }
      for (const id of mine.pending) { pending.get(id)?.resolve({ ok: false, error: "turn ended" }); pending.delete(id); }
      clearInterval(ping);
      for (const rid of [...asked]) decisions.get(rid)?.({ allow: false, reason: "the turn ended" });
      for (const rid of [...askedCredentials]) credentials.get(rid)?.(undefined);
      release();
      res.end();
    }
  });
}
