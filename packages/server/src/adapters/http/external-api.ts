// The external agents' listener (spec 07.5, 04.4, 04.7; milestone X). Separate from the UI listener, bound only to loopback or
// a private-network address, one token per agent. A remote client (for example a Claude Code session on another machine) reads
// its inbox, says when it is working, replies, reads rooms and sends messages. Adapted under D38 from the earlier Orcie private
// API (inbox, ack, reply, working, per-address lockout) and its host tools (read_room, send_message).
import type { UsageCounter } from "../../domain/usage.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { keepAlive } from "./keep-alive.js";
import { isIP } from "node:net";
import { EXTERNAL_BASE, EXTERNAL_LIMITS, isValidId, type ExternalInboxItem, type ExternalMessage } from "@orcie/contract";
import type { AuditLog, Clock, ControlStore, DeliveredMessage, DeliveryStore, Store } from "../../ports.js";
import type { Router } from "../../domain/conversation-router.js";
import { EXTERNAL_PROVIDER } from "../../domain/conversation-router.js";
import type { ExternalStore } from "../sqlite-external.js";
import { estimateTokens, utcDay } from "../../domain/budget.js";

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
}
export interface ExternalApi { readonly host: string; readonly port: number; stop(): Promise<void> }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startExternalApi(d: ExternalApiDeps): Promise<ExternalApi> {
  if (!allowedExternalHost(d.host)) throw new Error(`external agents' listener: refusing to bind ${d.host}; use loopback or a private-network address (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7)`);
  if (d.port !== 0 && d.port === d.uiPort) throw new Error("external agents' listener: its port must differ from the UI's");
  const failures = new Map<string, { n: number; until: number }>();
  const calls = new Map<string, number[]>();
  const now = () => d.clock.now();
  const refuse = (agentId: string | undefined, detail: string) => d.audit.record({ kind: "external.refused", ...(agentId ? { agentId } : {}), detail }, now());

  const msgView = (m: DeliveredMessage): ExternalMessage => ({ seq: m.seq, senderId: m.senderId, senderName: m.senderName, senderRole: m.senderRole, text: m.text, createdAt: m.createdAt, ...(m.tainted ? { tainted: true as const } : {}) });
  const visible = (agentId: string, conversationId: string): boolean => {
    if (!isValidId(conversationId) || !d.delivery.kind(conversationId)) return false;
    const members = d.delivery.members(conversationId);
    if (!members.some((m) => m.id === agentId)) return false;
    const deny = new Set(d.external.deny(agentId));
    return !members.some((m) => deny.has(m.id));
  };
  const mine = (agentId: string) => d.store.conversations().filter((c) => visible(agentId, c.id));
  const blocked = (agentId: string): "pause_all" | "paused" | "tokens" | "actions" | undefined => (d.control.paused() ? "pause_all" : d.router.blocked(agentId));
  const anyTainted = (agentId: string) => mine(agentId).some((c) => d.delivery.unhandledMember(agentId, c.id));
  const inbox = (agentId: string): ExternalInboxItem[] => mine(agentId).flatMap((c) => {
    const ms = d.delivery.unseen(agentId, c.id, EXTERNAL_LIMITS.inboxBatch);
    return ms.length ? [{ conversationId: c.id, kind: d.delivery.kind(c.id)!, title: d.delivery.title(c.id) ?? c.id, messages: ms.map(msgView) }] : [];
  });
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
    if (req.method === "POST" && route === "/working") {
      if (!closed(["conversationId", "on"], ["conversationId", "on"]) || typeof body["on"] !== "boolean" || typeof body["conversationId"] !== "string") return out(400, { error: "send {conversationId, on}", code: "bad_body" });
      const c = body["conversationId"];
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      d.router.externalWorking(agentId, c, body["on"] && !blocked(agentId));
      return out(200, { ok: true });
    }
    if (req.method === "POST" && (route === "/reply" || route === "/ack")) {
      const isReply = route === "/reply";
      if (!closed(isReply ? ["conversationId", "text", "upto"] : ["conversationId", "upto"], isReply ? ["conversationId", "text", "upto"] : ["conversationId", "upto"])
        || typeof body["conversationId"] !== "string" || typeof body["upto"] !== "number" || !Number.isSafeInteger(body["upto"]) || body["upto"] < 0) {
        return out(400, { error: isReply ? "send {conversationId, text, upto}" : "send {conversationId, upto}", code: "bad_body" });
      }
      const c = body["conversationId"], upto = body["upto"] as number;
      if (!visible(agentId, c)) return out(404, { error: "not found", code: "not_found" });
      const tx = isReply ? text(body["text"]) : undefined;
      if (isReply && tx === undefined) return out(400, { error: "text is required (send NO_REPLY to only mark read)", code: "bad_body" });
      if (tx === "long") return out(413, { error: `text is at most ${EXTERNAL_LIMITS.textMax} characters`, code: "too_long" });
      if (isReply && tx !== "NO_REPLY" && d.external.containsLiveToken(tx!)) { refuse(agentId, "a reply holding a live agent token; nothing was stored"); return out(400, { error: "the text holds a live agent token; nothing was posted", code: "contains_token" }); }
      const b = blocked(agentId);
      if (b && isReply && tx !== "NO_REPLY") { refuse(agentId, `reply while ${b}`); return out(423, { error: `this agent is stopped (${b}); nothing was posted`, code: "blocked" }); }
      // Only what was actually delivered can be marked read: never past the conversation's newest message.
      if (upto > (d.store.conversation(c)?.lastSeq ?? 0)) return out(400, { error: "upto is past the newest message", code: "bad_body" });
      const handled = d.delivery.unseen(agentId, c, 10_000).filter((x) => x.seq <= upto);
      const before = d.delivery.position(agentId, c);
      if (handled.length) d.delivery.advance(agentId, c, handled[handled.length - 1]!.seq);
      d.router.externalWorking(agentId, c, false);
      if (!isReply || tx === "NO_REPLY") return out(200, isReply ? { posted: null } : { ok: true });
      const ok = d.router.post(agentId, c, tx!, true); // D43: the platform cannot see what a remote client read; its posts are always tainted
      const estimatedTokens = estimateTokens(tx!.length + handled.reduce((n, x) => n + x.text.length, 0));
      d.control.addUsage(agentId, day, estimatedTokens, 1);
      // D120: an external agent's reply is one turn, counted to whoever the batch it answered counts to; its tokens are estimates.
      // #374: the estimated fallback goes to inputTokens, matching the priced tokens charged to the budget.
      if (d.usage) { const payer = d.usage.payer(c, handled); d.usage.started(agentId, c, payer); const ag = d.store.agent(agentId); d.usage.count({ agentId, providerId: ag?.providerId ?? "", model: ag?.model ?? "", providerAccountId: ag?.providerAccountId, payer, inputTokens: estimatedTokens, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estimated: true, turn: true }); d.usage.ended(agentId, c); }
      if (!ok) { refuse(agentId, "reply refused by the router"); return out(423, { error: "the reply could not be posted (paused, laid off or removed)", code: "blocked" }); }
      d.audit.record({ kind: "external.reply", agentId, conversationId: c, detail: `${tx!.length} characters` }, now());
      return out(200, { posted: lastOwn(agentId, c, before) });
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
