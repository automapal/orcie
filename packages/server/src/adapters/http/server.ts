import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { AddressInfo } from "node:net";
import { M1_ROUTES, isValidId, isValidSeq, type AgentView, type RoutePolicy, type SessionBody } from "@orcie/contract";
import { createRouteRegistry, isLocalRequest } from "../../route-registry.js";
import { openSqliteStore } from "../sqlite-store.js";
import { FakeProvider, type ScriptedReply } from "../fake-provider.js";
import { openSqliteSessions } from "../sqlite-sessions.js";
import { openSqliteWebSessions } from "../sqlite-web-sessions.js";
import { openSqliteTwoFactor } from "../sqlite-twofa.js";
import { openServerKey } from "../server-key.js";
import { createTwoFactor, type Refusal as TwoFactorRefusalCode } from "../../domain/twofa.js";
import { canSend, OWNER_VIEWER, type Viewer } from "../../domain/stream-filter.js";
import { createProviderRegistry } from "../../domain/provider-registry.js";
import { parsePostBody } from "../../domain/messages.js";
import { cpus, totalmem } from "node:os";
import type { HostResources } from "../../domain/resources.js";
import { agentNameKey, parseAddMember, parseCreateAgent, parseCreateRoom, parseUpdateAgent } from "../../domain/agents.js";
import { createToolHandlers } from "../../domain/agent-tools.js";
import { createHiring, hireCapHit, type HireCaps } from "../../domain/hiring.js";
import { createRouter } from "../../domain/conversation-router.js";
import { openSqliteAudit } from "../sqlite-audit.js";
import { openSqliteDelivery } from "../sqlite-delivery.js";
import { openSqliteMemory } from "../sqlite-memory.js";
import type { AgentContainers } from "../../domain/agent-containers.js";
import type { AgentRow, Clock, ProviderRegistry, Store } from "../../ports.js";

export interface ServerOptions {
  readonly port: number;
  readonly host?: string;
  readonly dataDir: string;
  /** Workspace every stored key carries (D20); one workspace in v1. */
  readonly workspaceId?: string;
  /** When set, each agent runs in its own container and turns go through it; otherwise agents are only what `providers` makes of them. */
  readonly containers?: AgentContainers;
  /** Created at start when no agent runs on its provider yet, so a fresh setup has someone to talk to. */
  readonly defaultAgent?: { name: string; providerId: string; model: string };
  readonly webDir?: string;
  /** Test-only fake sign-in as the owner. Refused in public mode and from non-local requests. */
  readonly testLogin?: boolean;
  /** The machine's size, for refusing a per-agent request the host cannot give. Defaults to this machine. */
  readonly hostResources?: HostResources;
  /** Creates the HR agent on this provider if it does not exist. The provider must be registered. */
  readonly hrProviderId?: string;
  /** The HR agent's model; defaults to the provider id (right for the fake provider only). */
  readonly hrModel?: string;
  /** Spec 02.3 hiring caps; defaults 40 agents in total and 10 hires an hour. */
  readonly hireCaps?: HireCaps;
  /** Session limits in milliseconds. Defaults: 14 days idle, 30 days after sign-in. */
  readonly sessionIdleMs?: number;
  readonly sessionMaxMs?: number;
  readonly publicMode?: boolean;
  /** Owner 2FA is required even before enrolling (ORCIE_REQUIRE_2FA=1); public mode always requires it (spec 04 section 2). */
  readonly require2fa?: boolean;
  /** Where the server key file is (default: the platform's config folder); `serverKey` (base64) replaces the file. */
  readonly serverKeyPath?: string;
  readonly serverKey?: string;
  /** The repository folder, which the key file must stay out of. */
  readonly repoDir?: string;
  /** A header set by a trusted tunnel that carries the client address; read only when given (spec 04 section 2). */
  readonly clientAddressHeader?: string;
  /** Providers by id. Defaults to the fake provider only. */
  readonly providers?: ProviderRegistry;
  readonly clock?: Clock;
}

export interface RunningServer {
  readonly url: string;
  readonly store: Store;
  /** Test seam: link tokens that are still pending. */
  pendingSignInLinks(): number;
  /** A one-time owner sign-in link for this machine (spec 04 section 1). Valid for ten minutes, once. */
  newSignInLink(): string;
  stop(): Promise<void>;
  /** Waits for background work (the fake agent's replies). */
  idle(): Promise<void>;
}

const LOOPBACK_BIND = new Set(["127.0.0.1", "::1", "localhost"]);
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
};
const BODY_LIMIT = 64 * 1024;
const REPLAY_WINDOW = 1000;
const agentViewOf = (a: AgentRow, status: AgentView["status"], lastReplyAt: string | undefined, workingIn: readonly string[] = []): AgentView => ({ id: a.id, name: a.name, kind: "container", providerId: a.providerId, model: a.model, status, workingIn, ...(lastReplyAt ? { lastReplyAt } : {}), role: a.role, resources: { cpus: a.cpus, memoryMb: a.memoryMb }, dmId: a.dmId, profile: a.profile, web: a.web });
/** A 400 body: the text, plus a stable code and field when the parser gave them. */
const refusal = (p: { error: string; code?: string; field?: string }) => ({ error: p.error, ...(p.code ? { code: p.code } : {}), ...(p.field ? { field: p.field } : {}) });
const LOCAL_SIGNIN: RoutePolicy = { method: "GET", pattern: "/api/local-signin", access: "local" };
const MINT_LINK: RoutePolicy = { method: "POST", pattern: "/api/local-signin/new", access: "local" };
const SIGNIN_TTL_MS = 10 * 60_000;
const MAX_PENDING_LINKS = 20;
const MAX_SESSIONS = 10; // spec 04 section 1: the oldest end first
const DEFAULT_SESSION_IDLE_MS = 14 * 24 * 3600_000; // D33 (lead): configurable defaults, 00.4.9
const DEFAULT_SESSION_MAX_MS = 30 * 24 * 3600_000;
const TEST_LOGIN: RoutePolicy = { method: "POST", pattern: "/api/test/login", access: "local" };
/** Test-only control surface for the fake provider (QA's L1 done test). Same guard as test login: local plus the service token. */
const TEST_CONTROLS: readonly RoutePolicy[] = [
  { method: "GET", pattern: "/api/test/turns", access: "local" },
  { method: "POST", pattern: "/api/test/script", access: "local" },
  { method: "POST", pattern: "/api/test/block", access: "local" },
  { method: "POST", pattern: "/api/test/release", access: "local" },
  { method: "POST", pattern: "/api/test/reset", access: "local" },
  { method: "POST", pattern: "/api/test/clock", access: "local" },
];

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const host = opts.host ?? "127.0.0.1";
  if (!LOOPBACK_BIND.has(host)) throw new Error(`refusing to bind ${host}: only a loopback address is allowed until auth lands (M3)`);
  if (opts.publicMode) {
    if (opts.testLogin) throw new Error("refusing to start: test login must be off in public mode");
    throw new Error("refusing to start: public mode is not available before M3");
  }
  // With the test flag and no clock given, the server's clock can be moved from outside (POST /api/test/clock).
  let clockOffsetMs = 0;
  const clock: Clock = opts.clock ?? (opts.testLogin ? { now: () => new Date(Date.now() + clockOffsetMs) } : { now: () => new Date() });
  const sessionIdleMs = opts.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
  const sessionMaxMs = opts.sessionMaxMs ?? DEFAULT_SESSION_MAX_MS;
  // The cookie lasts as long as the absolute limit, so closing the browser does not sign out either; the server still ends it when idle.
  const cookieAttrs = `Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessionMaxMs / 1000)}`;
  const workspaceId = opts.workspaceId ?? "default";
  const defaultFake = opts.providers ? undefined : new FakeProvider();
  const providers = opts.providers ?? (() => { const r = createProviderRegistry(); r.register(defaultFake!); return r; })();
  // The echo test agent exists only where the fake provider does; a real setup starts with HR alone (D33).
  const store = openSqliteStore(opts.dataDir, clock, workspaceId, { seedEcho: providers.ids().includes("fake") });
  const pending = new Set<Promise<void>>();
  const hostSize = opts.hostResources ?? { cpus: cpus().length, memoryMb: Math.floor(totalmem() / (1024 * 1024)) };
  opts.containers?.useLimits((id) => { const a = store.agent(id); return a ? { cpus: a.cpus, memoryMb: a.memoryMb } : undefined; });
  if (opts.hrProviderId !== undefined) {
    if (!providers.ids().includes(opts.hrProviderId)) { store.close(); throw new Error(`refusing to start: the HR agent's provider "${opts.hrProviderId}" is not registered`); }
    const hr = store.ensureHr(opts.hrProviderId, opts.hrModel);
    if (opts.containers) {
      const p = opts.containers.ensure(hr.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
      pending.add(p);
    }
  }
  if (opts.defaultAgent && !store.agents().some((a) => a.providerId === opts.defaultAgent!.providerId)) {
    const created = store.createAgent(opts.defaultAgent);
    if (opts.containers) {
      const p = opts.containers.ensure(created.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
      pending.add(p);
    }
  }
  const sessionStore = openSqliteSessions(opts.dataDir, workspaceId);
  const memory = openSqliteMemory(opts.dataDir, workspaceId);
  const delivery = openSqliteDelivery(opts.dataDir, workspaceId);
  const audit = openSqliteAudit(opts.dataDir, workspaceId);
  const twofaStore = openSqliteTwoFactor(opts.dataDir, workspaceId);
  const twofa = createTwoFactor({
    store: twofaStore, clock, audit, alwaysRequired: opts.require2fa === true, // public mode will also require it; it is refused at start until L2.5
    key: openServerKey({ dataDir: opts.dataDir, ...(opts.serverKeyPath ? { path: opts.serverKeyPath } : {}), ...(opts.serverKey ? { envKey: opts.serverKey } : {}), ...(opts.repoDir ? { repoDir: opts.repoDir } : {}) }),
  });
  const hiring = createHiring({
    store, providerIds: () => providers.ids(), host: hostSize, audit, clock, ...(opts.hireCaps ? { caps: opts.hireCaps } : {}),
    started: (id) => {
      if (!opts.containers) return;
      const p = opts.containers.ensure(id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
      pending.add(p);
    },
  });
  const toolsFor = createToolHandlers(memory, clock, (agentId, conversationId, text, tainted) => router.post(agentId, conversationId, text, tainted), hiring);
  // An agent as the API shows it: its live status from the router and the time of its last reply.
  const agentView = (a: AgentRow): AgentView => agentViewOf(a, router.status(a.id), store.lastReplyAt(a.id), router.workingIn(a.id));
  const router = createRouter({ store, delivery, memory, sessions: sessionStore, providers, clock, containers: opts.containers, toolsFor, audit, onError: (e) => console.error("agent turn failed:", e instanceof Error ? e.message : "unknown error") });
  const registry = createRouteRegistry();
  for (const p of M1_ROUTES) registry.register(p);
  registry.register(LOCAL_SIGNIN);
  registry.register(MINT_LINK);
  if (opts.testLogin) registry.register(TEST_LOGIN);
  if (opts.testLogin && defaultFake) for (const c of TEST_CONTROLS) registry.register(c);

  // Browser sign-ins, kept in the database by the sha256 of the cookie token, so a restart does not sign the owner out.
  const sessions = openSqliteWebSessions(opts.dataDir, workspaceId);
  sessions.purge(clock.now().getTime(), sessionIdleMs, sessionMaxMs);
  const touchEvery = Math.min(60_000, Math.floor(sessionIdleMs / 100)); // "last used" is written at most this often
  const hash = (t: string) => createHash("sha256").update(t).digest("hex");
  // The operator's CLI token (spec 04 section 4): a file in the data folder, mode 600, new at every start.
  mkdirSync(opts.dataDir, { recursive: true, mode: 0o700 });
  const serviceToken = randomBytes(32).toString("base64url");
  writeFileSync(join(opts.dataDir, "service-token"), serviceToken + "\n", { mode: 0o600 });
  chmodSync(join(opts.dataDir, "service-token"), 0o600); // writeFileSync keeps the mode of an existing file
  const signInTokens = new Map<string, number>(); // sha256 of the token -> expiry (ms since epoch)
  const streams = new Set<ServerResponse>();
  const webRoot = opts.webDir && existsSync(opts.webDir) ? realpathSync(opts.webDir) : undefined;

  const baseHeaders = (res: ServerResponse) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store");
  };
  const send = (res: ServerResponse, status: number, body?: unknown) => {
    if (body === undefined) { res.writeHead(status, { "Content-Length": 0 }); res.end(); return; }
    const data = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(data) });
    res.end(data);
  };
  const cookieToken = (req: IncomingMessage) => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === "sid") return v.join("=");
    }
    return undefined;
  };
  const sessionOf = (req: IncomingMessage) => {
    const t = cookieToken(req);
    if (!t) return undefined;
    const key = hash(t);
    const s = sessions.get(key);
    if (!s) return undefined;
    const now = clock.now().getTime();
    // Ends after the idle limit without use, or the absolute limit after sign-in, whichever comes first.
    if (now - s.last > sessionIdleMs || now - s.created > sessionMaxMs) { sessions.delete(key); return undefined; }
    if (now - s.last >= touchEvery) sessions.touch(key, now);
    return { ...s, key };
  };
  /** The client address for the 2FA lockout: the socket's, or the trusted tunnel's header when one is configured. */
  const clientAddress = (req: IncomingMessage) => {
    const h = opts.clientAddressHeader ? req.headers[opts.clientAddressHeader.toLowerCase()] : undefined;
    const v = typeof h === "string" ? h.split(",")[0]!.trim() : "";
    return /^[0-9A-Fa-f:.]{2,45}$/.test(v) ? v : (req.socket.remoteAddress ?? "unknown");
  };
  // 2FA refusals are the contract's TwoFactorRefusal / TooManyAttempts shapes: the code alone, no text (spec 04 section 2).
  const TWOFA_STATUS: Record<TwoFactorRefusalCode, number> = { bad_code: 400, too_many_attempts: 429, not_enrolled: 409, already_enrolled: 409, "2fa_key_unavailable": 503 };
  const twofaRefuse = (res: ServerResponse, r: TwoFactorRefusalCode) => {
    if (r === "2fa_key_unavailable") console.error("owner 2FA: the server key is missing or does not match the stored secret; run `orcie 2fa-reset` on this machine");
    return send(res, TWOFA_STATUS[r], r === "too_many_attempts" ? { error: r, retryAfter: 900 } : { error: r });
  };
  /** A new cookie and CSRF token for this browser; the old cookie stops working (spec 04 section 2). */
  const rotate = (res: ServerResponse, oldKey: string, passed: boolean) => {
    sessions.delete(oldKey);
    const sid = randomBytes(32).toString("base64url");
    addSession(sid, randomBytes(24).toString("base64url"), passed);
    res.setHeader("Set-Cookie", `sid=${sid}; ${cookieAttrs}`);
    return hash(sid);
  };
  const sameToken = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const readJson = (req: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> =>
    new Promise((done) => {
      if (!/^application\/json(\s*;|$)/i.test(req.headers["content-type"] ?? "")) { req.resume(); return done({ ok: false, status: 415 }); }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > BODY_LIMIT) { req.destroy(); done({ ok: false, status: 413 }); } else chunks.push(c);
      });
      req.on("end", () => {
        try { done({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); } catch { done({ ok: false, status: 400 }); }
      });
      req.on("error", () => done({ ok: false, status: 400 }));
    });

  const notFound = (res: ServerResponse) => send(res, 404, { error: "not_found" });

  function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
    if (!webRoot || (req.method !== "GET" && req.method !== "HEAD")) return notFound(res);
    let file: string | undefined;
    if (isSafeStaticPath(path)) {
      const candidate = resolve(join(webRoot, decodeURIComponent(path)));
      if (candidate.startsWith(webRoot + sep) && existsSync(candidate) && statSync(candidate).isFile()) {
        const real = realpathSync(candidate);
        if (real.startsWith(webRoot + sep)) file = real;
      }
    }
    // Unknown non-API paths get the same shell for every id, so ids are not revealed.
    file ??= join(webRoot, "index.html");
    if (!existsSync(file)) return notFound(res);
    const data = readFileSync(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Content-Length": data.length });
    res.end(req.method === "HEAD" ? undefined : data);
  }

  function sse(req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": ok\n\n");
    const viewer: Viewer = OWNER_VIEWER; // every session is the owner's until members exist (L2); they plug in here
    // Every event passes canSend, on the live path and on replay, before it is written to this stream.
    const send1 = (id: number, json: string) => {
      let ev: unknown;
      try { ev = JSON.parse(json); } catch { return; }
      if (typeof ev === "object" && ev !== null && canSend(viewer, ev as Record<string, unknown>)) res.write(frame(id, json));
    };
    const frame = (id: number, json: string) => `id: ${id}\ndata: ${json}\n\n`;
    const lastRaw = req.headers["last-event-id"];
    const last = typeof lastRaw === "string" && /^\d{1,15}$/.test(lastRaw) ? Number(lastRaw) : undefined;
    let live = true;
    const queue: Array<[number, string]> = [];
    const off = store.onEvent((id, json) => { if (live) send1(id, json); else queue.push([id, json]); });
    live = false;
    const max = store.maxEventId();
    if (last !== undefined) {
      const tooNew = last > max;
      const tooOld = max > 0 && last < store.minEventId() - 1 && max - last > REPLAY_WINDOW;
      if (tooNew || tooOld) {
        res.write(frame(max, JSON.stringify({ id: max, type: "resync" })));
      } else {
        let cursor = last;
        for (;;) {
          const batch = store.eventsAfter(cursor, 200);
          if (batch.length === 0) break;
          for (const e of batch) { send1(e.id, e.json); cursor = e.id; }
        }
        for (const [id, json] of queue) if (id > cursor) send1(id, json);
      }
    }
    queue.length = 0;
    live = true;
    streams.add(res);
    req.on("close", () => { off(); streams.delete(res); });
  }

  const addSession = (sid: string, csrf: string, passed = false) => {
    const now = clock.now().getTime();
    sessions.add(hash(sid), { csrf, created: now, last: now, passed }, MAX_SESSIONS);
  };
  const mintSignInLink = () => {
    const now = clock.now().getTime();
    for (const [k, exp] of signInTokens) if (exp < now) signInTokens.delete(k);
    while (signInTokens.size >= MAX_PENDING_LINKS) signInTokens.delete(signInTokens.keys().next().value as string);
    const token = randomBytes(32).toString("base64url");
    signInTokens.set(hash(token), clock.now().getTime() + SIGNIN_TTL_MS);
    return `http://${linkHost()}/api/local-signin?token=${token}`;
  };
  let linkHost = () => "127.0.0.1";
  const server = createServer(async (req, res) => {
    baseHeaders(res);
    try {
      const target = req.url ?? "";
      const hostHeader = req.headers.host ?? "";
      if (!target.startsWith("/") || target.startsWith("//") || !LOCAL_HOSTNAMES.has(hostHeader.replace(/:\d+$/, ""))) return send(res, 421, { error: "bad_host" });
      // The path used for the policy lookup is the exact path used for dispatch. URL.pathname would
      // normalise dot segments and route a request differently from how its access was decided.
      const q = target.indexOf("?");
      const path = q === -1 ? target : target.slice(0, q);
      const url = { searchParams: new URLSearchParams(q === -1 ? "" : target.slice(q + 1)) };
      const method = (req.method ?? "GET") as RoutePolicy["method"];

      if (!path.startsWith("/api/") && path !== "/api") return serveStatic(req, res, path);

      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${hostHeader}`) return send(res, 403, { error: "bad_origin" });

      const hit = registry.lookup(method, path);
      const session = sessionOf(req);
      // The 2FA gate (spec 04 section 2): a session that must pass the second factor and has not gets only the refusal, on
      // every owner or viewer route and on unknown ones, before anything else is looked at. Session, sign-out and the 2FA
      // routes stay open; routes that never use a session (health, local sign-in, test controls) are not affected.
      if (session && !session.passed && twofa.required() && (!hit || hit.policy.access === "owner" || hit.policy.access === "viewer")) {
        req.resume();
        return send(res, 403, { error: "2fa_required" });
      }
      if (!hit) return session ? notFound(res) : send(res, 401);

      const local = isLocalRequest({
        remoteAddress: req.socket.remoteAddress, host: hostHeader, headers: req.headers,
        rawHeaders: req.rawHeaders, requestTarget: target,
      });
      const { access } = hit.policy;
      if (access !== "health" && access !== "public") {
        const allowed = access === "local" ? local || !!session : !!session;
        if (!allowed) return send(res, 401);
      }
      if (method !== "GET" && hit.policy !== TEST_LOGIN && hit.policy !== MINT_LINK && !TEST_CONTROLS.includes(hit.policy) && !(method === "POST" && hit.policy.pattern === "/api/2fa/reset")) {
        const tok = req.headers["x-csrf-token"];
        if (!session || typeof tok !== "string" || !sameToken(tok, session.csrf)) return send(res, 403, { error: "csrf" });
      }

      const key = `${method} ${hit.policy.pattern}`;
      const id = hit.params["id"];
      if (id !== undefined && !isValidId(id)) return notFound(res);

      switch (key) {
        case "GET /api/health": return send(res, 200, { ok: true });
        case "GET /api/status": return send(res, 200, { version: process.env["ORCIE_VERSION"] ?? "0.0.0", build: process.env["ORCIE_BUILD"] ?? "dev" });
        case "GET /api/local-signin": {
          // Local requests only; a session cookie alone is not enough. Wrong, expired and reused tokens look the same.
          if (!local) return send(res, 401);
          const token = url.searchParams.get("token") ?? "";
          const key = hash(token);
          const expiry = signInTokens.get(key);
          if (token === "" || expiry === undefined || expiry < clock.now().getTime()) return send(res, 401);
          signInTokens.delete(key);
          const sid = randomBytes(32).toString("base64url");
          addSession(sid, randomBytes(24).toString("base64url"));
          res.writeHead(303, { Location: "/", "Set-Cookie": `sid=${sid}; ${cookieAttrs}`, "Content-Length": 0 });
          return res.end();
        }
        case "POST /api/local-signin/new": {
          // Service token plus a local request. A session cookie alone is not enough.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          req.resume();
          return send(res, 200, { link: mintSignInLink() });
        }
        case "GET /api/test/turns":
        case "POST /api/test/script":
        case "POST /api/test/block":
        case "POST /api/test/release":
        case "POST /api/test/reset":
        case "POST /api/test/clock": {
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken) || !defaultFake) { req.resume(); return send(res, 401); }
          if (key === "GET /api/test/turns") {
            return send(res, 200, { turns: defaultFake.turns.map((t) => ({
              agentId: t.agentId, model: t.model, prompt: t.prompt, system: t.system ?? "", sessionIn: t.sessionRef?.value ?? null, sessionOut: t.sessionOut, toolResults: t.toolResults,
            })) });
          }
          if (key === "POST /api/test/script") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            const r = b && typeof b === "object" ? b["replies"] : undefined;
            const okText = (x: unknown) => typeof x === "string" && x.length >= 1 && x.length <= 8000;
            const okCall = (c: unknown) => typeof c === "object" && c !== null && !Array.isArray(c) && ["args,name", "args,hold,name"].includes(Object.keys(c).sort().join()) && ((c as { hold?: unknown }).hold ?? true) === true
              && typeof (c as { name: unknown }).name === "string" && /^(?:[a-z_]{1,40}|WebSearch|WebFetch)$/.test((c as { name: string }).name)
              && typeof (c as { args: unknown }).args === "object" && (c as { args: unknown }).args !== null && !Array.isArray((c as { args: unknown }).args);
            const okReply = (x: unknown) => okText(x) || (typeof x === "object" && x !== null && !Array.isArray(x)
              && Object.keys(x).every((k) => k === "text" || k === "tools") && ((x as { text?: unknown }).text === undefined || okText((x as { text?: unknown }).text))
              && Array.isArray((x as { tools?: unknown }).tools) && (x as { tools: unknown[] }).tools.length >= 1 && (x as { tools: unknown[] }).tools.length <= 5 && (x as { tools: unknown[] }).tools.every(okCall));
            if (!b || Object.keys(b).join() !== "replies" || !Array.isArray(r) || r.length > 20 || !r.every(okReply)) {
              return send(res, 400, { error: "replies must be up to 20 entries: a string, or { text?, tools: [{ name, args, hold? }] } with 1 to 5 calls" });
            }
            defaultFake.script(r as ScriptedReply[]);
            return send(res, 200, { queued: r.length });
          }
          if (key === "POST /api/test/clock") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            const ms = b && typeof b === "object" ? b["advanceMs"] : undefined;
            if (!b || Object.keys(b).join() !== "advanceMs" || typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > 366 * 24 * 3600_000) {
              return send(res, 400, { error: "advanceMs must be an integer from 0 to 366 days" });
            }
            clockOffsetMs += ms;
            return send(res, 200, { now: clock.now().toISOString() });
          }
          req.resume();
          if (key === "POST /api/test/block") defaultFake.blockNext();
          else if (key === "POST /api/test/release") defaultFake.release();
          else defaultFake.reset();
          return send(res, 200, { ok: true });
        }
        case "POST /api/test/login": {
          // A local request is not enough (a container could forge the Host header): the caller must also hold the one-time
          // secret the server wrote at start, in a mode-600 file only the owner's own tools read (D31).
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Object.keys(b).join() !== "as" || b["as"] !== "owner") return send(res, 400, { error: "only {\"as\":\"owner\"} is supported" });
          const token = randomBytes(32).toString("base64url");
          addSession(token, randomBytes(24).toString("base64url"));
          res.setHeader("Set-Cookie", `sid=${token}; ${cookieAttrs}`);
          return send(res, 200, { ok: true });
        }
        case "GET /api/session": {
          const required = twofa.required();
          const body: SessionBody = {
            personId: "owner", displayName: "Owner", role: "owner", csrfToken: session!.csrf,
            secondFactorPassed: session!.passed || !required, secondFactorRequired: required, secondFactorEnrolled: twofa.enrolled(),
            personState: "approved", // every session is the owner's until people land (L2.2)
          };
          return send(res, 200, body);
        }
        case "GET /api/2fa": return send(res, 200, { recoveryCodesLeft: twofa.recoveryCodesLeft() });
        case "POST /api/2fa/enroll": {
          const body = await readJson(req);
          if (!body.ok || typeof body.value !== "object" || body.value === null || Array.isArray(body.value) || Object.keys(body.value).length > 0) return twofaRefuse(res, "bad_code");
          const r = twofa.enroll();
          return r.ok ? send(res, 200, { secret: r.secret, otpauthUri: r.otpauthUri }) : twofaRefuse(res, r.refusal);
        }
        case "POST /api/2fa/confirm":
        case "POST /api/2fa/verify": {
          const body = await readJson(req);
          const scopes = { session: session!.key, client: clientAddress(req) };
          const value = body.ok ? body.value : undefined;
          if (key === "POST /api/2fa/confirm") {
            const b = value as Record<string, unknown> | undefined;
            const code = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === "code" ? b["code"] : undefined;
            const r = twofa.confirm(code, scopes);
            if (!r.ok) return twofaRefuse(res, r.refusal);
            const kept = rotate(res, session!.key, true);
            sessions.deleteOthers(kept, false); // enrolling signs out every other session
            return send(res, 200, { recoveryCodes: r.recoveryCodes });
          }
          const r = twofa.verify(value, scopes);
          if (!r.ok) return twofaRefuse(res, r.refusal);
          const kept = rotate(res, session!.key, true);
          sessions.deleteOthers(kept, true); // other devices that already passed stay signed in
          return send(res, 204);
        }
        case "POST /api/2fa/reset": {
          // `orcie 2fa-reset` (lost phone): a local request with the service token. Signs the owner out everywhere.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          req.resume();
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          twofa.reset();
          sessions.deleteOthers("", false);
          return send(res, 204);
        }
        case "POST /api/session/logout": {
          const t = cookieToken(req);
          if (t) sessions.delete(hash(t));
          res.setHeader("Set-Cookie", "sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
          return send(res, 204);
        }
        case "GET /api/events": return sse(req, res);
        case "GET /api/conversations": return send(res, 200, { conversations: store.conversations() });
        case "GET /api/conversations/:id": {
          const c = store.conversation(id!);
          return c ? send(res, 200, c) : notFound(res);
        }
        case "GET /api/conversations/:id/messages": {
          const before = url.searchParams.get("before");
          const limit = url.searchParams.get("limit");
          const msgs = store.messages(id!, {
            topOnly: url.searchParams.get("topOnly") === "1",
            ...(before && isValidSeq(Number(before)) ? { before: Number(before) } : {}),
            ...(limit && /^\d{1,3}$/.test(limit) ? { limit: Number(limit) } : {}),
          });
          if (!msgs) return notFound(res);
          store.markRead(id!);
          return send(res, 200, { messages: msgs });
        }
        case "POST /api/conversations/:id/messages": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parsePostBody(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.error });
          const r = store.append({
            conversationId: id!, senderId: "owner", senderName: "Owner", senderRole: "owner",
            text: parsed.value.text, clientMessageId: parsed.value.clientMessageId,
            ...(parsed.value.parentSeq !== undefined ? { parentSeq: parsed.value.parentSeq } : {}),
          });
          if (r.status === "no-conversation" || r.status === "no-parent") return notFound(res);
          if (r.status === "created" && r.message.parentSeq === undefined) router.onMessage(id!, { senderId: r.message.senderId, senderRole: "owner", text: parsed.value.text });
          return send(res, r.status === "created" ? 201 : 200, { message: r.message, ...(r.thread ? { thread: r.thread } : {}) });
        }
        case "GET /api/conversations/:id/threads/:seq": {
          const seq = Number(hit.params["seq"]);
          if (!isValidSeq(seq)) return notFound(res);
          const t = store.thread(id!, seq);
          return t ? send(res, 200, t) : notFound(res);
        }
        case "GET /api/providers": {
          // Only the id and whether it can run a turn; never why a login failed.
          const list = await Promise.all(providers.ids().map(async (pid) => ({ id: pid, ready: (await providers.resolve(pid)).ok })));
          return send(res, 200, { providers: list });
        }
        case "GET /api/agents": return send(res, 200, { agents: store.agents().map(agentView) });
        case "POST /api/agents": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseCreateAgent(body.value, providers.ids(), hostSize);
          if (!parsed.ok) return send(res, 400, refusal(parsed));
          if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(parsed.value.name))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
          // Its own status per cap, so a client can tell "limit reached" from a bad body: 409 full, 429 too many this hour.
          const capped = hireCapHit(store, clock.now(), opts.hireCaps);
          if (capped) { audit.record({ kind: "hire.refused", detail: capped.reason }, clock.now()); return send(res, capped.cap === "total" ? 409 : 429, { error: capped.reason, code: capped.cap === "total" ? "agent_limit" : "hire_rate" }); }
          const created = store.createAgent({ name: parsed.value.name, providerId: parsed.value.providerId, model: parsed.value.model ?? parsed.value.providerId, ...(parsed.value.resources ? parsed.value.resources : {}), ...(parsed.value.profile ? { profile: parsed.value.profile } : {}), ...(parsed.value.web !== undefined ? { web: parsed.value.web } : {}) });
          // Start the container now so the first turn is quick; a failure is retried by the first turn.
          if (opts.containers) {
            const p = opts.containers.ensure(created.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
            pending.add(p);
          }
          return send(res, 201, agentView(created));
        }
        case "PATCH /api/agents/:id": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseUpdateAgent(body.value);
          if (!parsed.ok) return send(res, 400, refusal(parsed));
          const updated = store.updateProfile(id!, parsed.value.profile ?? {}, parsed.value.web);
          if (!updated) return notFound(res);
          const changed = [...Object.keys(parsed.value.profile ?? {}), ...(parsed.value.web !== undefined ? [`web=${parsed.value.web}`] : [])];
          audit.record({ kind: "agent.profile_changed", agentId: id!, detail: `fields: ${changed.join(", ") || "none"}` }, clock.now());
          return send(res, 200, agentView(updated));
        }
        case "POST /api/agents/:id/stop": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).length > 0) return send(res, 400, { error: "the body must be {}" });
          if (!store.agent(id!)) return notFound(res);
          return send(res, 200, { stopped: router.stop(id!) });
        }
        case "POST /api/rooms": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseCreateRoom(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.error });
          const room = store.createRoom(parsed.value);
          return room === "no-agent" ? notFound(res) : send(res, 201, room);
        }
        case "POST /api/rooms/:id/members": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseAddMember(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.error });
          const r = store.addRoomMember(id!, parsed.value.agentId);
          return r === "ok" ? send(res, 200, store.conversation(id!)) : notFound(res);
        }
        default: return send(res, 501, { error: "not_implemented" }); // search and files come later
      }
    } catch {
      if (!res.headersSent) send(res, 500, { error: "internal" });
    }
  });

  await new Promise<void>((ok, bad) => { server.once("error", bad); server.listen(opts.port, host, ok); });
  const addr = server.address() as AddressInfo;
  const urlHost = host === "::1" ? "[::1]" : host;
  linkHost = () => `${urlHost}:${addr.port}`;
  return {
    url: `http://${urlHost}:${addr.port}`,
    store,
    newSignInLink: () => mintSignInLink(),
    pendingSignInLinks: () => signInTokens.size,
    async idle() { do { while (pending.size > 0) await Promise.allSettled([...pending]); await router.idle(); } while (pending.size > 0); },
    async stop() {
      for (const s of streams) s.end();
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      store.close();
      sessionStore.close();
      sessions.close();
      twofaStore.close();
      memory.close();
      delivery.close();
      audit.close();
    },
  };
}

function isSafeStaticPath(path: string): boolean {
  if (path === "/" || path === "") return false;
  return !path.split("/").slice(1).some((s) => {
    let d: string;
    try { d = decodeURIComponent(s); } catch { return true; }
    return d === ".." || d === "." || d.includes("\\") || d.includes("\0") || d.includes("/") || d.startsWith(".");
  });
}
