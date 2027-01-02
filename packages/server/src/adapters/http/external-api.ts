// The external agents' listener (spec 07.5, 04.4, 04.7; milestone X). Separate from the UI listener, bound only to loopback or
// a private-network address, one token per agent. A remote client (for example a Claude Code session on another machine) reads
// its inbox, says when it is working, replies, reads rooms and sends messages. Adapted under D38 from the earlier Orcie private
// API (inbox, ack, reply, working, per-address lockout) and its host tools (read_room, send_message).
import type { UsageCounter } from "../../domain/usage.js";
import type { TodoService } from "../../domain/todos.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { keepAlive } from "./keep-alive.js";
import { isIP } from "node:net";
import { EXTERNAL_BASE, EXTERNAL_CLIENT, EXTERNAL_DEVICE_LIMITS, EXTERNAL_LIMITS, compareExternalVersions, isValidId, type ExternalCapability, type ExternalClaimView, type ExternalHello, type ExternalInboxItem, type ExternalMessage, type MessageStep } from "@orcie/contract";
import type { AuditLog, Clock, ControlStore, DeliveredMessage, DeliveryStore, Store, ToolContext } from "../../ports.js";
import { EXTERNAL_TOOLS, EXTERNAL_TOOLS_KEPT_OUT } from "../external-tools.js";
import type { Router, TypingCard } from "../../domain/conversation-router.js";
import { EXTERNAL_PROVIDER } from "../../domain/conversation-router.js";
import type { Claim, DeviceHello, ExternalStore } from "../sqlite-external.js";
import { estimateTokens, utcDay } from "../../domain/budget.js";
import { scrubTokens } from "../../domain/scrub-tokens.js";

/** Loopback or a private-network address only (07.5): never 0.0.0.0, ::, or a public address. */
export function allowedExternalHost(h: string): boolean {
  // An IP literal only: a hostname would let a DNS answer decide what is bound (QA on 06a21da).
  if (isIP(h) === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(h) === 6) { const x = h.toLowerCase(); return x === "::1" || /^f[cd][0-9a-f]{2}:/.test(x); }
  return false;
}

export interface ExternalApiDeps {
  host: string; port: number; uiPort: number;
  store: Store; delivery: DeliveryStore; router: Router; control: ControlStore; external: ExternalStore; audit: AuditLog; clock: Clock;
  /** D120: who used which agent. */
  usage?: UsageCounter;
  /** #1669 [automapal-orcie-be]: personal to-dos (/x/v1/todos); absent, the routes answer 404. */
  todos?: () => TodoService | undefined;
  /** byo-agents §9.6 [automapal-orcie-be-2]: the owner's grant for a room shared by another Orcie; undefined for every other conversation. */
  grant?(agentId: string, conversationId: string): "discuss" | "execute" | undefined;
  /**
   * #1659 slice 2 [automapal-orcie-be-4] (d1659 §7): `wakes` and, where `grant` gave none, the sharing grant for one batch.
   * Absent, items carry neither (the old shape).
   */
  inboxFlags?(agentId: string, conversationId: string, messages: readonly DeliveredMessage[]): { wakes: boolean; grant?: "discuss" | "execute" } | undefined;
  /**
   * byo-agents §9.4 [automapal-orcie-be-4]: ask_owner for an external agent (parseAsk, the request limits and dedupe). The
   * route has checked the body's shape, the conversation, the claim, a stop and tokens; this answers the status and body.
   */
  ask?(agentId: string, conversationId: string, body: Record<string, unknown>): { status: number; body: unknown };
  /** byo-agents §9.7 [automapal-orcie-be-4]: the id of the Orcie task the agent runs, when someone set it (§9.4 createdBy). */
  taskOf?(agentId: string): string | undefined;
  /**
   * byo-agents §9.5 assigner wake [automapal-orcie-be-4]: whose post in the claimed batch started the work (the newest person, or
   * an agent whose post asks this one), kept on the claim so the reply can wake that agent.
   */
  startedBy?(agentId: string, conversationId: string, messages: readonly DeliveredMessage[]): string | undefined;
  /** #1631 gap 5 [automapal-orcie-fe-2]: the card's waiting-for-owner and offline marks, added to every card this API sends. */
  cardFlags?(agentId: string, conversationId: string): Pick<TypingCard, "owner" | "offline">;
  /** §9.5: after a reply posts, the line saying replies stopped waking their assigner, when that cap was just reached. */
  assignerCap?(agentId: string, conversationId: string, posted: { seq: number; text: string }): void;
  /**
   * #2036 row 1 [automapal-orcie-fe]: run one platform tool (EXTERNAL_TOOLS) for the agent, through the same handlers and tool gate
   * as a container agent's turn. Absent, /tools answers 404.
   */
  tool?(ctx: ToolContext, name: string, args: unknown): Promise<string>;
  /**
   * #2036 gap 2 [automapal-orcie-be-4]: vault_list and vault_get for an external agent, through the agent tools' own checks (grants,
   * provider, taint, audit). `tainted`: one of its conversations holds a member message not yet handled (as read_room). Absent: 404.
   */
  /** `tainted` is the agent's conversations that hold an unhandled member message (the taint rule reads each one's relaxed mode). */
  vault?(agentId: string, tool: "vault_list" | "vault_get", args: Record<string, unknown>, tainted: readonly string[]): Promise<{ status: number; body: unknown }>;
  /**
   * #2036 gap 5 (Q148) [automapal-orcie-fe-3]: a peer's DM to this agent when it is shared with another Orcie. `open`: a DM waits
   * for its answer (read_room and send_message are refused meanwhile, as a container agent's peer turn has neither). `charged`: a
   * reply's usage, counted to the pairing's peer budget when the conversation is a peerdm. `ended`: the batch was answered or
   * acknowledged, so the DM desk sends `unavailable` if nothing was posted and starts the next DM.
   */
  peerDm?: {
    open(agentId: string): boolean;
    charged(agentId: string, conversationId: string, day: string, tokens: number, actions: number): void;
    ended(agentId: string, conversationId: string): void;
  };
  /** #1661: the client versions hello checks; EXTERNAL_CLIENT unless a test raises them. */
  client?: { readonly minVersion: string; readonly recommendedVersion: string };
}
export interface ExternalApi { readonly host: string; readonly port: number; stop(): Promise<void> }

const CLAIM_ID = /^[0-9a-f]{32}$/;
/** §9.7 [automapal-orcie-be-4]: the typing event's card, from the stored claim (never the time of the call). */
const cardOf = (cl: Claim): TypingCard => ({
  claimId: cl.claimId, ...(cl.createdAt ? { claimAt: cl.createdAt } : {}), ...(cl.step && cl.stepAt ? { step: cl.step, stepAt: cl.stepAt } : {}),
  ...(cl.progressAt ? { progressAt: cl.progressAt } : {}), ...(cl.stalledAt ? { stalled: true as const } : {}),
});
export { cardOf as claimCard };
/** byo-agents §9.7: a claim as its agent sees it; no message text but the posted message it already wrote. */
const claimView = (cl: Claim): ExternalClaimView => ({
  claimId: cl.claimId, conversationId: cl.conversationId, ...(cl.taskId ? { taskId: cl.taskId } : {}),
  state: cl.state === "done" ? "done" : cl.waiting ? "waiting_session" : "open", expiresAt: cl.expiresAt,
  ...(cl.state === "done" ? { posted: cl.posted === null ? null : JSON.parse(cl.posted) as ExternalClaimView["posted"] } : {}),
  // §9.5: stalled is a mark on an open claim, not a state, so a runner that switches on state is unchanged.
  ...(cl.state === "open" && cl.stalledAt ? { stalled: true as const } : {}),
});
const STEP_STATUS = ["running", "done", "failed", "skipped"] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** #1661: a runner's device id is a random UUID (d1661 §2). */
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADAPTER_OUTPUT = /^[a-z0-9-]{1,32}$/;
/** #1661: what this server does with the capabilities a client may announce. */
const SUPPORTED_CAPABILITIES: readonly ExternalCapability[] = ["claim", "progress", "ask", "session"];
/** A label shown to the owner: control characters removed, trimmed, at most nameMax. */
const label = (v: string) => v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "").trim().slice(0, EXTERNAL_DEVICE_LIMITS.nameMax);
type HelloBody = DeviceHello;
/** #1661 §3.1: the closed hello body, or undefined. */
function parseHello(b: Record<string, unknown>): HelloBody | undefined {
  const keys = ["deviceId", "deviceName", "clientVersion", "adapters", "capabilities", "sessions"];
  if (!Object.keys(b).every((k) => keys.includes(k))) return undefined;
  const { deviceId, deviceName, clientVersion, adapters, capabilities, sessions } = b;
  if (typeof deviceId !== "string" || !DEVICE_ID.test(deviceId)) return undefined;
  if (deviceName !== undefined && (typeof deviceName !== "string" || deviceName.length > EXTERNAL_DEVICE_LIMITS.nameMax)) return undefined;
  if (typeof clientVersion !== "string" || compareExternalVersions(clientVersion, clientVersion) === undefined) return undefined;
  if (!Array.isArray(adapters) || adapters.length > EXTERNAL_DEVICE_LIMITS.adaptersMax) return undefined;
  const ads: { name: string; output: string }[] = [];
  for (const a of adapters as unknown[]) {
    if (!a || typeof a !== "object" || Array.isArray(a)) return undefined;
    const o = a as Record<string, unknown>;
    if (!Object.keys(o).every((k) => k === "name" || k === "output")) return undefined; // no cmd, args, paths or environment
    if (typeof o["name"] !== "string" || !o["name"] || o["name"].length > EXTERNAL_DEVICE_LIMITS.nameMax || typeof o["output"] !== "string" || !ADAPTER_OUTPUT.test(o["output"])) return undefined;
    const name = label(o["name"]);
    if (!name || ads.some((x) => x.name === name)) return undefined;
    ads.push({ name, output: o["output"] });
  }
  if (!Array.isArray(capabilities) || capabilities.length > EXTERNAL_DEVICE_LIMITS.capabilitiesMax || !capabilities.every((c) => typeof c === "string" && c.length <= 32)) return undefined;
  const ses: { conversationId: string; adapter: string }[] = [];
  if (sessions !== undefined) {
    if (!Array.isArray(sessions) || sessions.length > EXTERNAL_DEVICE_LIMITS.sessionsMax) return undefined;
    for (const x of sessions as unknown[]) {
      if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
      const o = x as Record<string, unknown>;
      if (!Object.keys(o).every((k) => k === "conversationId" || k === "adapter")) return undefined;
      if (typeof o["conversationId"] !== "string" || !isValidId(o["conversationId"]) || typeof o["adapter"] !== "string" || !ads.some((a) => a.name === o["adapter"])) return undefined;
      if (ses.some((s) => s.conversationId === o["conversationId"])) return undefined;
      ses.push({ conversationId: o["conversationId"], adapter: o["adapter"] });
    }
  }
  return { id: deviceId.toLowerCase(), name: typeof deviceName === "string" ? label(deviceName) : "", clientVersion, adapters: ads, capabilities: capabilities as string[], sessions: ses };
}

const REVOKED = { error: "this agent is no longer shared with the person who asked; stop, nothing will be posted", code: "revoked" } as const;

export async function startExternalApi(d: ExternalApiDeps): Promise<ExternalApi> {
  if (!allowedExternalHost(d.host)) throw new Error(`external agents' listener: refusing to bind ${d.host}; use loopback or a private-network address (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7)`);
  if (d.port !== 0 && d.port === d.uiPort) throw new Error("external agents' listener: its port must differ from the UI's");
  const cardWith = (cl: Claim): TypingCard => ({ ...cardOf(cl), ...d.cardFlags?.(cl.agentId, cl.conversationId) });
  const failures = new Map<string, { n: number; until: number }>();
  const calls = new Map<string, number[]>();
  /** byo-agents §9.3: progress calls per agent in the last minute, a tighter limit inside `calls`. */
  const progressCalls = new Map<string, number[]>();
  /** #1661: hello calls per agent in the last minute (the fake clock), a tighter limit inside `calls`. */
  const helloCalls = new Map<string, number[]>();
  const client = d.client ?? EXTERNAL_CLIENT;
  const now = () => d.clock.now();
  const refuse = (agentId: string | undefined, detail: string) => d.audit.record({ kind: "external.refused", ...(agentId ? { agentId } : {}), detail }, now());

  const msgView = (m: DeliveredMessage): ExternalMessage => ({ seq: m.seq, senderId: m.senderId, senderName: m.senderName, senderRole: m.senderRole, text: m.text, createdAt: m.createdAt, ...(m.tainted ? { tainted: true as const } : {}), ...(m.meta ? { meta: m.meta } : {}) });
  const visible = (agentId: string, conversationId: string): boolean => {
    if (!isValidId(conversationId) || !d.delivery.kind(conversationId)) return false;
    const members = d.delivery.members(conversationId);
    if (!members.some((m) => m.id === agentId)) return false;
    const deny = new Set(d.external.deny(agentId));
    return !members.some((m) => deny.has(m.id));
  };
  const mine = (agentId: string) => d.store.conversations().filter((c) => visible(agentId, c.id));
  const blocked = (agentId: string): "pause_all" | "paused" | "tokens" | "actions" | undefined => (d.control.paused() ? "pause_all" : d.router.blocked(agentId));
  // #2036 Q148: a peerdm's member line is the peer's; the owner can't answer there (read_only), so it taints only while its DM is open.
  const anyTainted = (agentId: string) => d.peerDm?.open(agentId) === true || mine(agentId).some((c) => c.kind !== "peerdm" && d.delivery.unhandledMember(agentId, c.id));
  // #2036 gap 2 [automapal-orcie-be-4]: the same filter for the vault, as the conversations it reads: the non-peerdm ones with an
  // unhandled member message (ruling #9287). An open peer DM is refused before this, with 403 tainted, like send_message and /ask.
  const taintedIn = (agentId: string) => mine(agentId).filter((c) => c.kind !== "peerdm" && d.delivery.unhandledMember(agentId, c.id)).map((c) => c.id);
  /** byo-agents §9.2: the open claim that has not lapsed. A lapsed one stays open until it is claimed again or answered. */
  const live = (cl: Claim | undefined) => (cl && Date.parse(cl.expiresAt) > now().getTime() ? cl : undefined);
  /** d1659 §9 [automapal-orcie-be]: unseen messages less the ones withdrawn when a share was revoked. A leading run of withdrawn
   *  ones is marked read, so they never come back; the rest are skipped until the agent reads past them. */
  const unseen = (agentId: string, c: string, n: number): DeliveredMessage[] => {
    const w = d.external.withdrawnSeqs(agentId, c);
    if (!w.size) return d.delivery.unseen(agentId, c, n);
    const all = d.delivery.unseen(agentId, c, n + w.size);
    let lead = 0;
    while (lead < all.length && w.has(all[lead]!.seq)) lead++;
    if (lead) d.delivery.advance(agentId, c, all[lead - 1]!.seq);
    return all.filter((x) => !w.has(x.seq)).slice(0, n);
  };
  const inbox = (agentId: string): ExternalInboxItem[] => mine(agentId).flatMap((c) => {
    if (live(d.external.openClaim(agentId, c.id))) return [];
    const ms = unseen(agentId, c.id, EXTERNAL_LIMITS.inboxBatch);
    return ms.length ? [{ conversationId: c.id, kind: d.delivery.kind(c.id)!, title: d.delivery.title(c.id) ?? c.id, messages: ms.map(msgView), ...grantOf(agentId, c.id, ms) }] : [];
  });
  /** byo §9.6: the C4 grant wins; otherwise the d1659 §7 sharing grant, if the server gives one. */
  const grantOf = (agentId: string, cid: string, ms: readonly DeliveredMessage[]) => {
    const g = d.grant?.(agentId, cid);
    const x = d.inboxFlags?.(agentId, cid, ms);
    const grant = g ?? x?.grant;
    return { ...(x ? { wakes: x.wakes } : {}), ...(grant ? { grant } : {}) };
  };
  const lastOwn = (agentId: string, conversationId: string, after: number) => {
    const ms = d.delivery.messagesAfter(conversationId, after, 500).filter((m) => m.senderId === agentId);
    return ms.length ? msgView(ms[ms.length - 1]!) : null;
  };

  /** BYO pairing (design §1): `orcie link` trades a code for the agent's token. No bearer yet, so it shares the per-address failure count. */
  async function link(req: IncomingMessage, out: (s: number, b: unknown) => void, ip: string, f: { n: number; until: number } | undefined) {
    let raw = "";
    for await (const c of req) { raw += c; if (raw.length > 1024) return out(413, { error: "body too large", code: "too_long" }); }
    let code: unknown;
    try { const v = JSON.parse(raw) as unknown; const ks = v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : []; if (ks.length !== 1 || ks[0] !== "code") throw new Error(); code = (v as Record<string, unknown>)["code"]; if (typeof code !== "string") throw new Error(); }
    catch { return out(400, { error: "send {code}", code: "bad_body" }); }
    const agentId = d.external.redeemLinkCode(code as string, now());
    const agent = agentId ? d.store.agent(agentId) : undefined;
    if (!agentId || !agent || agent.providerId !== EXTERNAL_PROVIDER || !d.store.agents().some((a) => a.id === agentId)) {
      const n = (f ? f.n : 0) + 1;
      failures.set(ip, { n, until: n >= EXTERNAL_LIMITS.failedAuthPerAddress ? Date.now() + EXTERNAL_LIMITS.lockoutMs : 0 });
      if (n === EXTERNAL_LIMITS.failedAuthPerAddress) refuse(undefined, "repeated bad link codes from one address; locked out for 60 s");
      await sleep(200);
      return out(401, { error: "invalid or expired code", code: "bad_code" });
    }
    const token = d.external.issue(agentId, now()); // rotates: any older token stops
    d.external.markLinked(agentId, now());
    d.audit.record({ kind: "external.linked", agentId, detail: "linked with a pairing code; new token issued, the old one stopped" }, now());
    return out(200, { token, agentId, name: agent.name });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const ip = req.socket.remoteAddress ?? "?";
    const out = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(body));
    };
    const f = failures.get(ip);
    if (f && f.until > Date.now()) { req.resume(); return out(429, { error: "too many failed attempts; try again later", code: "rate_limited" }); }
    if (req.method === "POST" && new URL(req.url ?? "/", "http://x").pathname.replace(/\/+$/, "") === `${EXTERNAL_BASE}/link`) return link(req, out, ip, f);
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const agentId = token ? d.external.agentFor(token) : undefined;
    /** The token still names this agent and the agent is still employed (a rotate, revoke or lay-off ends an open poll). */
    const stillValid = () => d.external.agentFor(token) === agentId && d.store.agents().some((a) => a.id === agentId);
    const agent = agentId ? d.store.agent(agentId) : undefined;
    if (!agentId || !agent || agent.providerId !== EXTERNAL_PROVIDER || !d.store.agents().some((a) => a.id === agentId)) {
      const n = (f ? f.n : 0) + 1;
      failures.set(ip, { n, until: n >= EXTERNAL_LIMITS.failedAuthPerAddress ? Date.now() + EXTERNAL_LIMITS.lockoutMs : 0 });
      if (n === EXTERNAL_LIMITS.failedAuthPerAddress) refuse(undefined, "repeated bad tokens from one address; locked out for 60 s");
      req.resume(); await sleep(200);
      return out(401, { error: "unauthorized" });
    }
    failures.delete(ip);
    const t = Date.now(), recent = (calls.get(agentId) ?? []).filter((x) => x > t - 60_000);
    if (recent.length >= EXTERNAL_LIMITS.requestsPerMinute) { req.resume(); refuse(agentId, "rate limited"); return out(429, { error: "too many requests; slow down", code: "rate_limited" }); }
    recent.push(t); calls.set(agentId, recent);
    d.external.touch(agentId, now());
    // #1661 §3.2: the header marks this agent's device seen; an unknown or another agent's id is ignored, and the call is the same.
    const devHeader = req.headers["x-orcie-device"];
    const device = typeof devHeader === "string" && DEVICE_ID.test(devHeader) && d.external.seen(agentId, devHeader.toLowerCase(), now()) ? devHeader.toLowerCase() : undefined;

    const u = new URL(req.url ?? "/", "http://x");
    const path = u.pathname.replace(/\/+$/, "");
    if (!path.startsWith(EXTERNAL_BASE)) { req.resume(); return out(404, { error: "not found", code: "not_found" }); }
    const route = path.slice(EXTERNAL_BASE.length) || "/";
    let raw = "";
    for await (const c of req) { raw += c; if (raw.length > 64 * 1024) return out(413, { error: "body too large", code: "too_long" }); }
    let body: Record<string, unknown> = {};
    if (req.method === "POST") {
      try { const v = raw ? JSON.parse(raw) as unknown : {}; if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(); body = v as Record<string, unknown>; }
      catch { return out(400, { error: "the body must be a JSON object", code: "bad_body" }); }
    }
    const closed = (keys: string[], required: string[]) => Object.keys(body).every((k) => keys.includes(k)) && required.every((k) => k in body);
    const intParam = (k: string, def: number, max: number) => { const v = u.searchParams.get(k); if (v === null) return def; return /^[0-9]{1,9}$/.test(v) ? Math.min(Number(v), max) : NaN; };
    const text = (v: unknown): string | "long" | undefined => (typeof v !== "string" || v.trim() === "" ? undefined : v.length > EXTERNAL_LIMITS.textMax ? "long" : v.trim());
    const day = utcDay(now());
    let m: RegExpMatchArray | null;

    if (req.method === "POST" && route === "/hello") {
      const t = now().getTime(), recent = (helloCalls.get(agentId) ?? []).filter((x) => x > t - 60_000);
      if (recent.length >= EXTERNAL_DEVICE_LIMITS.helloPerMinute) { refuse(agentId, "hello rate limited"); return out(429, { error: "too many hello calls; retry later", code: "rate_limited" }); }
      recent.push(t); helloCalls.set(agentId, recent);
      const h = parseHello(body);
      if (!h) return out(400, { error: "send {deviceId, deviceName?, clientVersion, adapters[{name, output}], capabilities[], sessions?[{conversationId, adapter}]}", code: "bad_body" });
      const old = (compareExternalVersions(h.clientVersion, client.minVersion) ?? -1) < 0;
      if (d.external.hello(agentId, h, now(), old) === "full") {
        refuse(agentId, "hello: too many devices online");
        return out(429, { error: `all ${EXTERNAL_DEVICE_LIMITS.maxDevices} of this agent's devices are online`, code: "too_many_devices" });
      }
      if (old) {
        refuse(agentId, `hello: client ${h.clientVersion} below ${client.minVersion}`);
        return out(426, { error: `this server needs orcie-external ${client.minVersion} or later`, code: "upgrade_required", minVersion: client.minVersion, docs: "docs/ops/external-agents-protocol.md" });
      }
      const sent = new Set(h.capabilities);
      const ok: ExternalHello = {
        accepted: SUPPORTED_CAPABILITIES.filter((c) => sent.has(c)), minVersion: client.minVersion, recommendedVersion: client.recommendedVersion,
        heartbeatMs: EXTERNAL_DEVICE_LIMITS.heartbeatMs,
        ...((compareExternalVersions(h.clientVersion, client.recommendedVersion) ?? -1) < 0 ? { notice: `orcie-external ${client.recommendedVersion} is available; this one is ${h.clientVersion}` } : {}),
      };
      return out(200, ok);
    }
    if (req.method === "POST" && route === "/bye") {
      const id = body["deviceId"], reason = body["reason"];
      if (!closed(["deviceId", "reason"], ["deviceId", "reason"]) || typeof id !== "string" || !DEVICE_ID.test(id) || (reason !== "exit" && reason !== "upgrade")) return out(400, { error: "send {deviceId, reason: exit | upgrade}", code: "bad_body" });
      d.external.bye(agentId, id.toLowerCase(), reason, now()); // another agent's or an unknown id changes nothing, and answers the same
      res.writeHead(204, { "cache-control": "no-store" }); return void res.end();
    }
    if (req.method === "GET" && route === "/me") return out(200, { agentId, name: agent.name });
    if (req.method === "GET" && route === "/conversations") {
      return out(200, { conversations: mine(agentId).map((c) => ({ conversationId: c.id, kind: d.delivery.kind(c.id), title: d.delivery.title(c.id) ?? c.id })) });
    }
    if (req.method === "GET" && route === "/inbox") {
      const wait = intParam("wait", 0, EXTERNAL_LIMITS.waitMaxSeconds);
      if (Number.isNaN(wait)) return out(400, { error: "wait must be 0 to 30 seconds", code: "bad_body" });
      const until = Date.now() + wait * 1000;
      for (;;) {
        if (!stillValid()) return out(401, { error: "unauthorized" });
        const b = blocked(agentId);
        if (b) return out(200, { conversations: [], blocked: b });
        const items = inbox(agentId);
        if (items.length || Date.now() >= until || req.socket.destroyed) return out(200, { conversations: items });
        await sleep(400);
      }
    }
    if (req.method === "POST" && route === "/claim") {
      if (!closed(["conversationId"], ["conversationId"]) || typeof body["conversationId"] !== "string") return out(400, { error: "send {conversationId}", code: "bad_body" });
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      // Stopped (Pause all, its own pause, a daily limit): no text leaves and no claim is made or renewed, as /inbox shows nothing.
      const stop = blocked(agentId);
      if (stop) { refuse(agentId, `claim while ${stop}`); return out(423, { error: `this agent is stopped (${stop}); nothing was claimed`, code: "blocked", blocked: stop }); }
      const ttlMs = EXTERNAL_LIMITS.claimTtlMs, t = now().getTime(), expiresAt = new Date(t + ttlMs).toISOString();
      const open = d.external.openClaim(agentId, c);
      if (live(open)) return out(409, { error: "this conversation's batch is claimed; answer it or wait for the claim to lapse", code: "claimed", retryAfterMs: Math.max(1, Date.parse(open!.expiresAt) - t) });
      if (open) {
        // Lapsed: offered again with the same id and upto, so a restarted runner resumes the same unit of work. Not a new claim: no audit.
        // The dead turn's steps (§9.3) are dropped, so the next reply shows only the steps of the turn that wrote it.
        const ms = open.revoked ? [] : unseen(agentId, c, EXTERNAL_LIMITS.inboxBatch).filter((x) => x.seq <= open.upto);
        if (ms.length) { d.external.reofferClaim(open.claimId, expiresAt, now()); if (device) d.external.markClaim(agentId, device, c, now()); return out(200, { claimId: open.claimId, upto: open.upto, ttlMs, messages: ms.map(msgView) }); }
        d.external.finishClaim(open.claimId, null, now()); // already read past it (an old-style ack): nothing left to resume
      }
      const ms = unseen(agentId, c, EXTERNAL_LIMITS.inboxBatch);
      if (!ms.length) return out(200, { claimId: null, upto: d.delivery.position(agentId, c), ttlMs, messages: [] });
      const upto = ms[ms.length - 1]!.seq;
      const cl = d.external.createClaim(agentId, c, upto, expiresAt, now(), d.taskOf?.(agentId), d.startedBy?.(agentId, c, ms));
      d.audit.record({ kind: "external.claim", agentId, conversationId: c, detail: `upto ${upto}, ${ms.length} messages` }, now());
      if (device) d.external.markClaim(agentId, device, c, now());
      return out(200, { claimId: cl.claimId, upto, ttlMs, messages: ms.map(msgView) });
    }
    if (req.method === "POST" && route === "/working") {
      // §9.7: `waiting: "session"` only renews an open claim (on:true with its id).
      if (!closed(["conversationId", "on", "claimId", "waiting"], ["conversationId", "on"]) || typeof body["on"] !== "boolean" || typeof body["conversationId"] !== "string"
        || ("claimId" in body && (typeof body["claimId"] !== "string" || !CLAIM_ID.test(body["claimId"])))
        || ("waiting" in body && (body["waiting"] !== "session" || body["on"] !== true || !("claimId" in body)))) return out(400, { error: "send {conversationId, on, claimId?, waiting? (\"session\", with on:true and claimId)}", code: "bad_body" });
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      const waiting = body["waiting"] === "session";
      let wasWaiting = false, upto = 0, card: TypingCard | undefined;
      if ("claimId" in body) {
        const cl = d.external.getClaim(body["claimId"] as string);
        if (!cl || cl.agentId !== agentId || cl.conversationId !== c || cl.state !== "open") return out(404, { error: "no open claim with that id here", code: "not_found" });
        // d1659 §9: the person who asked no longer talks to this agent. The claim stays open so the turn's reply can be kept back.
        if (cl.revoked) { d.router.externalWorking(agentId, c, false); return out(409, REVOKED); }
        wasWaiting = cl.waiting; upto = cl.upto;
        // The card is read after the renewal: one that changed waiting_session is progress and clears a stall (§9.5).
        if (body["on"]) { d.external.renewClaim(cl.claimId, new Date(now().getTime() + EXTERNAL_LIMITS.claimTtlMs).toISOString(), waiting, now()); card = cardWith(d.external.getClaim(cl.claimId) ?? cl); }
        // The turn ended without an answer (the CLI failed): nothing was posted under this id, so it is dropped and the messages
        // stay unseen; the next claim is a new one that can take newer messages too.
        else d.external.releaseClaim(cl.claimId);
      }
      const on = body["on"] && !blocked(agentId);
      // §9.7: the card says "waiting for the session" and how many messages queue behind the claim; a renewal without it clears that.
      // Each renewal carries the claim's stored times (cardOf), so a reloaded card does not restart its clocks.
      if (on && waiting) d.router.externalWaiting(agentId, c, d.delivery.unseen(agentId, c, 10_000).filter((x) => x.seq > upto).length, card);
      else if (on && wasWaiting) d.router.externalWaiting(agentId, c, undefined, card);
      else d.router.externalWorking(agentId, c, on, on ? card : undefined);
      return out(200, { ok: true });
    }
    if (req.method === "POST" && route === "/progress") {
      const st = body["step"], status = body["status"], ms = body["ms"], note = body["publicNote"];
      if (!closed(["conversationId", "claimId", "step", "status", "ms", "publicNote"], ["conversationId", "claimId", "step", "status"])
        || typeof body["conversationId"] !== "string" || typeof body["claimId"] !== "string" || !CLAIM_ID.test(body["claimId"])
        || typeof st !== "string" || st.trim().length === 0 || st.length > EXTERNAL_LIMITS.stepMax || /[\r\n\u2028\u2029]/.test(st)
        || !(STEP_STATUS as readonly unknown[]).includes(status)
        || (ms !== undefined && (typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > EXTERNAL_LIMITS.stepMsMax))
        || (note !== undefined && (typeof note !== "string" || note.length > EXTERNAL_LIMITS.publicNoteMax))) {
        return out(400, { error: "send {conversationId, claimId, step (1-80 characters, one line), status (running|done|failed|skipped), ms?, publicNote? (at most 500)}", code: "bad_body" });
      }
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      const cl = d.external.getClaim(body["claimId"] as string);
      if (!cl || cl.agentId !== agentId || cl.conversationId !== c || cl.state !== "open") return out(404, { error: "no open claim with that id here", code: "not_found" });
      const pr = (progressCalls.get(agentId) ?? []).filter((x) => x > t - 60_000);
      if (pr.length >= EXTERNAL_LIMITS.progressPerMinute) { refuse(agentId, "progress rate limited"); return out(429, { error: `at most ${EXTERNAL_LIMITS.progressPerMinute} progress calls a minute`, code: "rate_limited" }); }
      pr.push(t); progressCalls.set(agentId, pr);
      if (d.external.containsLiveToken(st) || (typeof note === "string" && d.external.containsLiveToken(note))) { refuse(agentId, "a progress step holding a live agent token; nothing was stored"); return out(400, { error: "the step holds a live agent token; nothing was stored", code: "contains_token" }); }
      // #1631 gap 6 [automapal-orcie-fe-3]: any other secret (a GitHub or API key, a private key, a Bearer value) in the step or its
      // note is stored and shown redacted ("[token:github]"), never as sent. Redaction never lengthens the text; the cut is a guard.
      const step = scrubTokens(st).slice(0, EXTERNAL_LIMITS.stepMax);
      const pub = typeof note === "string" ? scrubTokens(note).slice(0, EXTERNAL_LIMITS.publicNoteMax) : "";
      const row: MessageStep = { step, status: status as MessageStep["status"], ...(ms !== undefined ? { ms: ms as number } : {}), ...(pub.length > 0 ? { publicNote: pub } : {}) };
      const r = d.external.addStep(cl.claimId, row, now());
      if (r === "closed") return out(404, { error: "no open claim with that id here", code: "not_found" });
      if (r === "full") return out(429, { error: `at most ${EXTERNAL_LIMITS.stepsPerClaim} steps under one claim`, code: "too_many_steps" });
      if (!blocked(agentId)) { const after = d.external.getClaim(cl.claimId); d.router.externalStep(agentId, c, step, after && cardWith(after)); }
      return out(200, { ok: true });
    }
    if (req.method === "POST" && route === "/ask" && d.ask) {
      // byo-agents §9.4 [automapal-orcie-be-4]: an approval is the built-in agents' alone (it gates an action this server runs).
      if (body["kind"] === "approval") return out(400, { error: "an external agent cannot ask for an approval; ask a decision, an input or an fyi", code: "bad_body" });
      if (!closed(["conversationId", "claimId", "kind", "title", "body", "options", "urgency"], ["conversationId", "kind", "title"])
        || typeof body["conversationId"] !== "string"
        || ("claimId" in body && (typeof body["claimId"] !== "string" || !CLAIM_ID.test(body["claimId"])))) {
        return out(400, { error: "send {conversationId, claimId?, kind (decision|input|fyi), title, body?, options?, urgency?}", code: "bad_body" });
      }
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      if ("claimId" in body) {
        const cl = d.external.getClaim(body["claimId"] as string);
        if (!cl || cl.agentId !== agentId || cl.conversationId !== c || cl.state !== "open") return out(404, { error: "no open claim with that id here", code: "not_found" });
      }
      const b = blocked(agentId);
      if (b) { refuse(agentId, `ask while ${b}`); return out(423, { error: `this agent is stopped (${b}); nothing was asked`, code: "blocked" }); }
      // Q154 [automapal-orcie-be-3]: an ask is a side channel like send_message, so it waits while a peer's DM awaits its answer.
      if (d.peerDm?.open(agentId)) { refuse(agentId, "ask while a peer's message waits for its answer"); return out(403, { error: "refused: a peer's message waits for your answer; answer it with reply first", code: "tainted" }); }
      const texts = [body["title"], body["body"], ...(Array.isArray(body["options"]) ? body["options"] : [])].filter((x): x is string => typeof x === "string");
      if (texts.some((x) => d.external.containsLiveToken(x))) { refuse(agentId, "an ask holding a live agent token; nothing was asked"); return out(400, { error: "the request holds a live agent token; nothing was asked", code: "contains_token" }); }
      const r = d.ask(agentId, c, Object.fromEntries(Object.entries(body).filter(([k]) => k !== "claimId" && k !== "conversationId")));
      return out(r.status, r.body);
    }
    // #2036 gap 2 [automapal-orcie-be-4]: the vault (vault_list, vault_get), open to an external agent only where the server's
    // provider rule lets it (relaxed mode, D102). The secret is in the answer, which is never cached (out's no-store).
    if (d.vault && ((req.method === "GET" && route === "/vault") || (req.method === "POST" && route === "/vault/get"))) {
      const get = route === "/vault/get";
      if (get && (!closed(["service"], ["service"]) || typeof body["service"] !== "string")) return out(400, { error: "send {service}", code: "bad_body" });
      const b = blocked(agentId);
      if (b) { refuse(agentId, `${get ? "vault_get" : "vault_list"} while ${b}`); return out(423, { error: `this agent is stopped (${b})`, code: "blocked" }); }
      // ruling #9287: no secret while a peer's message waits, so it can't leak into the peer chat.
      if (d.peerDm?.open(agentId)) { refuse(agentId, `${get ? "vault_get" : "vault_list"} while a peer's message waits for its answer`); return out(403, { error: "refused: a peer's message waits for your answer; answer it with reply first", code: "tainted" }); }
      const r = await d.vault(agentId, get ? "vault_get" : "vault_list", get ? { service: body["service"] } : {}, taintedIn(agentId));
      return out(r.status, r.body);
    }
    // byo-agents §9.7 [automapal-orcie-be-4]: what became of a claim, for a runner that restarted mid-turn. Its own claims only.
    if (req.method === "GET" && (m = route.match(/^\/claims\/([^/]+)$/))) {
      const cl = CLAIM_ID.test(m[1]!) ? d.external.getClaim(m[1]!, now()) : undefined;
      if (!cl || cl.agentId !== agentId) return out(404, { error: "no claim with that id", code: "not_found" });
      return out(200, claimView(cl));
    }
    if (req.method === "GET" && route === "/claims") {
      const taskId = u.searchParams.get("taskId");
      if (!taskId || taskId.length > 200) return out(400, { error: "send ?taskId=", code: "bad_body" });
      return out(200, { items: d.external.listClaims(agentId, taskId, now(), EXTERNAL_LIMITS.claimsListMax).map(claimView) });
    }
    if (req.method === "POST" && (route === "/reply" || route === "/ack")) {
      const isReply = route === "/reply";
      // §9.2: by claimId; the older upto bodies stay for one release. One or the other, never both.
      const byClaim = "claimId" in body, key = byClaim ? "claimId" : "upto";
      const keys = isReply ? ["conversationId", "text", key] : ["conversationId", key];
      if (!closed(keys, keys) || typeof body["conversationId"] !== "string"
        || (byClaim ? typeof body["claimId"] !== "string" || !CLAIM_ID.test(body["claimId"]) : typeof body["upto"] !== "number" || !Number.isSafeInteger(body["upto"]) || body["upto"] < 0)) {
        return out(400, { error: isReply ? "send {conversationId, text, claimId}" : "send {conversationId, claimId}", code: "bad_body" });
      }
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      let claim: Claim | undefined;
      if (byClaim) {
        claim = d.external.getClaim(body["claimId"] as string, now()); // §9.7: past claimKeepDays it is gone (404)
        if (!claim || claim.agentId !== agentId || claim.conversationId !== c) return out(404, { error: "no claim with that id here", code: "not_found" });
        // A repeat: the same answer, nothing posted again.
        if (claim.revoked) {
          // d1659 §9: the reply is kept for the agent's sharer, not posted; the batch is marked read. A repeat is the same answer.
          if (claim.state === "open") {
            const tr = isReply ? text(body["text"]) : undefined;
            d.external.finishClaim(claim.claimId, typeof tr === "string" && tr !== "NO_REPLY" && tr !== "long" ? JSON.stringify({ withheld: true, text: tr }) : null, now());
            const h = d.delivery.unseen(agentId, c, 10_000).filter((x) => x.seq <= claim!.upto);
            if (h.length) d.delivery.advance(agentId, c, h[h.length - 1]!.seq);
          }
          d.router.externalWorking(agentId, c, false);
          return out(409, REVOKED);
        }
        if (claim.state === "done") { d.router.externalWorking(agentId, c, false); return out(200, isReply ? { posted: claim.posted === null ? null : JSON.parse(claim.posted) as unknown } : { ok: true }); }
      }
      const upto = claim ? claim.upto : body["upto"] as number;
      const tx = isReply ? text(body["text"]) : undefined;
      if (isReply && tx === undefined) return out(400, { error: "text is required (send NO_REPLY to only mark read)", code: "bad_body" });
      if (tx === "long") return out(413, { error: `text is at most ${EXTERNAL_LIMITS.textMax} characters`, code: "too_long" });
      if (isReply && tx !== "NO_REPLY" && d.external.containsLiveToken(tx!)) { refuse(agentId, "a reply holding a live agent token; nothing was stored"); return out(400, { error: "the text holds a live agent token; nothing was posted", code: "contains_token" }); }
      const b = blocked(agentId);
      if (b && isReply && tx !== "NO_REPLY") { refuse(agentId, `reply while ${b}`); return out(423, { error: `this agent is stopped (${b}); nothing was posted`, code: "blocked" }); }
      // Only what was actually delivered can be marked read: never past the conversation's newest message.
      if (upto > (d.store.conversation(c)?.lastSeq ?? 0)) return out(400, { error: "upto is past the newest message", code: "bad_body" });
      const handled = unseen(agentId, c, 10_000).filter((x) => x.seq <= upto);
      const before = d.delivery.position(agentId, c);
      if (handled.length) d.delivery.advance(agentId, c, handled[handled.length - 1]!.seq);
      d.router.externalWorking(agentId, c, false);
      if (!isReply || tx === "NO_REPLY") { if (claim) d.external.finishClaim(claim.claimId, null, now()); d.peerDm?.ended(agentId, c); return out(200, isReply ? { posted: null } : { ok: true }); }
      const steps = claim ? d.external.steps(claim.claimId) : [];
      const ok = d.router.post(agentId, c, tx!, true, undefined, steps); // D43: the platform cannot see what a remote client read; its posts are always tainted
      const estimatedTokens = estimateTokens(tx!.length + handled.reduce((n, x) => n + x.text.length, 0));
      d.control.addUsage(agentId, day, estimatedTokens, 1);
      d.peerDm?.charged(agentId, c, day, estimatedTokens, 1);
      d.peerDm?.ended(agentId, c); // after the post, whose agentPosted runs first
      // D120: an external agent's reply is one turn, counted to whoever the batch it answered counts to; its tokens are estimates.
      // #374: the estimated fallback goes to inputTokens, matching the priced tokens charged to the budget.
      if (d.usage) { const payer = d.usage.payer(c, handled); d.usage.started(agentId, c, payer); const ag = d.store.agent(agentId); d.usage.count({ agentId, providerId: ag?.providerId ?? "", model: ag?.model ?? "", providerAccountId: ag?.providerAccountId, payer, inputTokens: estimatedTokens, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estimated: true, turn: true }); d.usage.ended(agentId, c); }
      if (!ok) { refuse(agentId, "reply refused by the router"); return out(423, { error: "the reply could not be posted (paused, laid off or removed)", code: "blocked" }); }
      d.audit.record({ kind: "external.reply", agentId, conversationId: c, detail: `${tx!.length} characters` }, now());
      const posted = lastOwn(agentId, c, before);
      if (claim) d.external.finishClaim(claim.claimId, JSON.stringify(posted), now());
      if (claim && posted && typeof posted.seq === "number") d.assignerCap?.(agentId, c, posted);
      return out(200, { posted });
    }
    if ((m = route.match(/^\/conversations\/([^/]+)\/messages$/))) {
      let c: string;
      try { c = decodeURIComponent(m[1]!); } catch { return out(404, { error: "not found", code: "not_found" }); }
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      const b = blocked(agentId);
      if (b) { refuse(agentId, `${req.method === "GET" ? "read_room" : "send_message"} while ${b}`); return out(423, { error: `this agent is stopped (${b})`, code: "blocked" }); }
      if (req.method === "GET") {
        if (anyTainted(agentId)) { refuse(agentId, "read_room while a conversation holds an unhandled member message"); return out(403, { error: "refused: one of your conversations holds a member message the owner has not answered since (04.7)", code: "tainted" }); }
        const limit = intParam("limit", 50, EXTERNAL_LIMITS.readMax), after = intParam("after", -1, 1e9);
        if (Number.isNaN(limit) || Number.isNaN(after) || limit < 1) return out(400, { error: "after and limit must be whole numbers; limit 1 to 200", code: "bad_body" });
        const last = d.store.conversation(c)?.lastSeq ?? 0;
        const from = after >= 0 ? after : Math.max(0, last - limit);
        d.control.addUsage(agentId, day, 0, 1);
        return out(200, { messages: d.delivery.messagesAfter(c, from, limit).map(msgView) });
      }
      if (req.method === "POST") {
        if (!closed(["text"], ["text"])) return out(400, { error: "send {text}", code: "bad_body" });
        if (d.peerDm?.open(agentId)) { refuse(agentId, "send_message while a peer's message waits for its answer"); return out(403, { error: "refused: a peer's message waits for your answer; answer it with reply first", code: "tainted" }); }
        const tx = text(body["text"]);
        if (tx === undefined) return out(400, { error: "text is required", code: "bad_body" });
        if (tx === "long") return out(413, { error: `text is at most ${EXTERNAL_LIMITS.textMax} characters`, code: "too_long" });
        if (d.external.containsLiveToken(tx)) { refuse(agentId, "a message holding a live agent token; nothing was stored"); return out(400, { error: "the text holds a live agent token; nothing was posted", code: "contains_token" }); }
        const before = d.store.conversation(c)?.lastSeq ?? 0;
        if (!d.router.post(agentId, c, tx, true)) { refuse(agentId, "send refused by the router"); return out(423, { error: "the message could not be posted", code: "blocked" }); }
        d.control.addUsage(agentId, day, estimateTokens(tx.length), 1);
        d.audit.record({ kind: "external.send", agentId, conversationId: c, detail: `${tx.length} characters` }, now());
        return out(200, { posted: lastOwn(agentId, c, before) });
      }
    }
    // #2036 row 1 [automapal-orcie-fe]: the platform tool set (EXTERNAL_TOOLS). Each call runs the container agent's own handler behind
    // the tool gate, as a turn in conversationId that is tainted whenever any of the agent's conversations is (04.7): the gate then
    // refuses the GATED tools. Never relaxed: the owner's relaxed mode is for turns the platform runs and can see.
    if (d.tool && req.method === "GET" && route === "/tools") return out(200, { tools: EXTERNAL_TOOLS, keptOut: EXTERNAL_TOOLS_KEPT_OUT });
    if (d.tool && (m = route.match(/^\/tools\/([a-z_]{1,64})$/)) && req.method === "POST") {
      const name = m[1]!;
      const kept = EXTERNAL_TOOLS_KEPT_OUT[name];
      if (kept !== undefined) { refuse(agentId, `tool ${name}: kept out`); return out(400, { error: `${name} is not offered here: ${kept}`, code: "kept_out" }); }
      if (!EXTERNAL_TOOLS.some((t) => t.name === name)) return out(404, { error: "no such tool", code: "not_found" });
      if (!closed(["conversationId", "args"], ["conversationId"]) || typeof body["conversationId"] !== "string") return out(400, { error: "send {conversationId, args}", code: "bad_body" });
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      const b = blocked(agentId);
      if (b) { refuse(agentId, `tool ${name} while ${b}`); return out(423, { error: `this agent is stopped (${b})`, code: "blocked" }); }
      // d1669 §1 "on behalf of": the latest person in the open claim, with none the person who registered the agent (as /todos).
      const cl = d.external.openClaim(agentId, c);
      const human = cl ? d.delivery.unseen(agentId, c, 10_000).filter((x) => x.seq <= cl.upto && (x.senderRole === "member" || x.senderRole === "owner")).at(-1) : undefined;
      const ctx: ToolContext = { agentId, conversationId: c, tainted: anyTainted(agentId), ownerOnly: false, onBehalfOf: human ? human.senderId : agent.hiredBy ?? "owner" };
      d.control.addUsage(agentId, day, 0, 1);
      try {
        const result = await d.tool(ctx, name, body["args"] ?? {});
        d.audit.record({ kind: "external.tool", agentId, conversationId: c, detail: name }, now());
        return out(200, { result });
      } catch (e) {
        return out(403, { error: scrubTokens(e instanceof Error ? e.message : "refused"), code: "refused" });
      }
    }
    // #1669 [automapal-orcie-be]: personal to-dos (d1669 §4–§6).
    const svc = route === "/todos" || route.startsWith("/todos/") ? d.todos?.() : undefined;
    if (svc) {
      // Q154 [automapal-orcie-be-3]: assigning or withdrawing a to-do waits, like send_message, while a peer's DM awaits its answer.
      if (req.method === "POST" && d.peerDm?.open(agentId)) { refuse(agentId, "todo while a peer's message waits for its answer"); return out(403, { error: "refused: a peer's message waits for your answer; answer it with reply first", code: "tainted" }); }
      const claimRoom = () => {
        const given = typeof body["conversationId"] === "string" ? body["conversationId"] : u.searchParams.get("conversationId") ?? undefined;
        if (given !== undefined && visible(agentId, given) && d.external.openClaim(agentId, given)) return given;
        return mine(agentId).find((c) => d.external.openClaim(agentId, c.id))?.id;
      };
      if (req.method === "POST" && route === "/todos") {
        const h = req.headers["idempotency-key"];
        const p = svc.parse(body, typeof h === "string" ? h : undefined);
        if ("status" in p) return out(p.status, p.body);
        // §4: the source room is the open claim's room, else the given one, else the one room the agent may assign in.
        const src = claimRoom() ?? p.conversationId ?? mine(agentId).find((c) => d.store.conversation(c.id) !== undefined)?.id;
        if (src === undefined) return out(400, { error: "send conversationId", code: "bad_body" });
        // A: the latest human sender in the open claim; with none, the person who registered the agent.
        const cl = d.external.openClaim(agentId, src);
        const human = cl ? d.delivery.unseen(agentId, src, 10_000).filter((x) => x.seq <= cl.upto && (x.senderRole === "member" || x.senderRole === "owner")).at(-1) : undefined;
        const aId = human ? human.senderId : agent.hiredBy ?? "owner";
        const r = svc.assign({ agentId, src, inRoom: visible(agentId, src), aId, parsed: p });
        return out(r.status, r.body);
      }
      if (req.method === "GET" && route === "/todos/recipients") {
        const c = u.searchParams.get("conversationId") ?? claimRoom();
        if (c === undefined || !visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
        return out(200, { recipients: svc.recipients(c) });
      }
      if ((m = route.match(/^\/todos\/(td_[A-Za-z0-9_-]{1,64})(\/withdraw)?$/))) {
        if (req.method === "GET" && !m[2]) { const t = svc.get(agentId, m[1]!); return t ? out(200, { todo: t }) : out(404, { error: "not found", code: "not_found" }); }
        if (req.method === "POST" && m[2]) {
          if (Object.keys(body).length) return out(400, { error: "send {}", code: "bad_body" });
          const r = svc.withdraw(agentId, m[1]!);
          return out(r.status, r.body);
        }
      }
    }
    return out(404, { error: "not found", code: "not_found" });
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      console.error("external listener error:", e instanceof Error ? e.message : "unknown error");
      try { if (!res.headersSent) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "internal error" })); } } catch { /* closed */ }
    });
  });
  keepAlive(server);
  await new Promise<void>((ok, bad) => { server.once("error", bad); server.listen(d.port, d.host, ok); });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : d.port;
  return {
    host: d.host, port,
    stop: () => new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); }),
  };
}
