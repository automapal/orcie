// #1662 slice 2 [automapal-orcie-be-2]: core's side of chat channels (docs/design/d1662-chat-channels.md §3–§6, §9, §10):
// `channel.pair`, `channel.deliver` and `hook.verify` from a plugin, the per-binding hook keys, and the owner's binding ops.
// Vendor ids never reach the audit; sender ids are kept only as hashes; secret values never reach the plugin.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  PLUGIN_CHAT_CHANNEL_LIMITS as L, PLUGIN_CHANNEL_FILE_LIMITS as FL, PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_HOOK_KEY, PLUGIN_UNSAFE_TEXT, PLUGIN_CHANNEL_FILE_TYPES, channelFileMediaType, isChannelVendorId, isPluginAudienceSlot,
  type ChannelBindingFilesView, type PluginChannelDeliverFile, type PluginChatChannelEntry, type PluginGrants, type PluginHookVerifyCode, type PluginHookVerifyScheme,
} from "@orcie/contract";
import type { ChannelBindingFiles, ChannelBindingRow, ChannelGrant, ChannelMode, ChannelKeys, ChannelReach, ChannelSenders, ChannelStore } from "../ports.js";
import { PluginRpcError } from "./plugin-rpc.js";
import { openChannelSecret, sealChannelSecret } from "../adapters/sqlite-channels.js";
import { createJwksCache, type JwksFetch } from "./plugin-jwks.js";
import { parseKey } from "../adapters/plugin-oauth.js";
import type { CloudSignIn } from "../adapters/cloud-client.js";
import type { PushClaims } from "./cloud-push.js";
import { CLOUD_HEADERS } from "./cloud-push-intake.js";

const BINDING_REF_PURPOSE = "orcie-plugin-binding-ref/v1";
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SECRET_MAX = 4096;
const TENANTS_MAX = 50;
export const CHANNEL_BINDING_ID = /^[0-9a-f]{32}$/;
export const CHANNEL_RULE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GUEST_ID = /^guest:([0-9a-f]{32}):([0-9a-f]{32})$/;
/** How often the host runs `sweep()`; an `events_full` refusal waits for the next one (§5). */
export const CHANNEL_SWEEP_MS = 10 * MINUTE;
/** The open hook requests core holds at once, by count and by header and body bytes; the oldest go first. */
export const HOOK_REQUESTS_MAX = 256;
export const HOOK_REQUEST_BYTES_MAX = 8 * 1024 * 1024;

/** An owner op's refusal: the code fe shows and the HTTP status. */
export class ChannelOpError extends Error {
  constructor(readonly code: string, readonly status: number) { super(`channel op failed: ${code}`); }
}

/** What the host knows about the calling plugin. */
export interface PluginChannelsCtx {
  readonly pluginId: string;
  readonly installId: string;
  readonly grants: PluginGrants;
  readonly name?: string;
  /** Channel ids the plugin registered this run. */
  readonly registered: ReadonlySet<string>;
  readonly running: boolean;
  /** The `messages.post` thread ref for a room thread. */
  threadRef(conversationId: string, seq: number): string;
  /** #1795 §14.1 [automapal-orcie-be-4]: the install's `key:"rs256"` slots, which `hook.verify` refuses. */
  readonly keySlots?: readonly string[];
}

export interface GuestPost {
  readonly binding: ChannelBindingRow;
  readonly senderId: string;
  /** "name (guest · plugin · group)". */
  readonly senderName: string;
  readonly text: string;
  readonly parentSeq?: number;
  readonly entryLabel: string;
  /** #1794 §5 [automapal-orcie-be-4]: the line has files; post it but wake the agent only through the returned `wake`. */
  readonly holdWake?: boolean;
  /** #2035 §15 [automapal-orcie-be]: the room the line goes to, and the one agent it wakes (null: post it and wake nobody). */
  readonly conversationId: string;
  readonly wakeAgent: string | null;
}

/** #1794 §5 [automapal-orcie-be-4]: `wake` starts the held turn once `after` settles (the files' turn wait), or now without it. */
export interface GuestPosted { seq: number; threadSeq: number; wake?(after?: Promise<unknown>): void }

/** #1794 §5 [automapal-orcie-be-4]: `wake` once, when `after` settles either way (the wait never rejects; a revoke still wakes). */
export function heldWake(wake: () => void): (after?: Promise<unknown>) => void {
  let woke = false;
  const once = () => { if (!woke) { woke = true; wake(); } };
  return (after) => { if (after) after.then(once, once); else once(); };
}

export interface PluginChannelsDeps {
  readonly store: ChannelStore;
  serverKey(): Buffer;
  audit(kind: string, detail: string): void;
  now?(): number;
  /** An install-wide secret (`grants.secrets`) value. */
  pluginSecret(pluginId: string, slot: string): string | undefined;
  canPost(conversationId: string): boolean;
  isAgentMember(conversationId: string, agentId: string): boolean;
  /** `too_long` / `holds_secret` when core's member text checks refuse it. */
  checkText(text: string): "too_long" | "holds_secret" | undefined;
  postGuest(p: GuestPost): GuestPosted;
  /** Best effort: `channel.unbound`. */
  callPlugin(pluginId: string, method: string, params: unknown): Promise<unknown>;
  /** §9: marks the room's guest lines of a binding `removed`. */
  markChannelRemoved(bindingId: string): void;
  /** The install's granted channel entries, its name and install id; undefined when not installed. */
  pluginInfo(pluginId: string): { name: string; installId: string; channels: readonly PluginChatChannelEntry[] } | undefined;
  /** §10: the plugin's newest `channel.*` audit lines. */
  recentAudit?(pluginId: string): Array<{ at: string; kind: string; detail: string }>;
  /** §5: the install's dedupe-row cap (tests lower it). */
  readonly eventCap?: number;
  /** #1795 §14.2 [automapal-orcie-be]: one guarded GET of a manifest's `jwksUrl`; without it `jwt-rs256` answers `no_keys`. */
  readonly jwks?: JwksFetch;
  /** #1795 §14.3 [automapal-orcie-be-4]: forget a binding's cached `oauth.token` answers (slot set/clear, revoke). */
  oauthDrop?(pluginId: string, bindingId: string): void;
  /** #1794 §3 [automapal-orcie-be-4]: a posted line's `files[]` (channel-files-in.ts); only a new line's, never a duplicate's. */
  filesIn?(binding: ChannelBindingRow, messageKey: string, files: readonly PluginChannelDeliverFile[], posted: { seq: number; senderLabel?: string }): Promise<unknown> | void;
  /** #1794 §7 [automapal-orcie-be-4]: the binding was revoked (by the owner or a plugin remove): its running and held files end. */
  filesRevoked?(bindingId: string): void;
  /**
   * #2035 §15.2 [automapal-orcie-be]: makes the chat group's room (kind "room", `channel` set) with the agents in this order and
   * `createdBy` as its creator; undefined when it can't. Without it a `room` binding can't pair.
   */
  createChatRoom?(r: { title: string; agentIds: readonly string[]; createdBy: string; channel: { pluginId: string; bindingId: string } }): string | undefined;
  /** #2035 §15.2: drops a room made by `createChatRoom` when the pair that needed it failed. */
  dropChatRoom?(conversationId: string): void;
  /** #2035 §15.3: the room's agents in join order; `wakeable` when a guest line may wake it (§15.4). */
  roomAgents?(conversationId: string): ReadonlyArray<{ id: string; name: string; wakeable: boolean }>;
  /** #2035 §15.3: the agent that last answered in the thread whose top is `threadSeq`. */
  lastAnswerer?(conversationId: string, threadSeq: number): string | undefined;
  /** #2035 §15.3: the roster reply to the group, in the line's thread (channel-replies.ts `roster`). */
  roster?(pluginId: string, bindingId: string, conversationId: string, threadSeq: number, text: string): void;
  /** #2035 §15.3: the workspace language for the roster reply; "en" without it. */
  locale?(): string;
  /**
   * Q159 (#2038 §6.2) [automapal-orcie-fe-2]: the cloud provider id when the install's channel runs through the shared
   * app, undefined in own mode. Read once, at create: the row keeps it.
   */
  cloudReach?(pluginId: string, channelId: string): string | undefined;
  /** Q159 §4: the cloud's chat calls (cloud-client.ts). Without them a cloud binding can't register its code. */
  readonly cloud?: Pick<CloudSignIn, "chatCode" | "chatBind" | "chatUnbind">;
  /** Q159 §4.3: the waits between unbind tries (tests shorten them). */
  readonly unbindWaitsMs?: readonly number[];
  /** Q159 §4.3: a timer for the unbind retry; setTimeout without it. */
  later?(fn: () => void, ms: number): void;
  /** #2038 §6.2 [automapal-orcie-be]: the install's saved reach (plugins.ts `saveSettings`); a binding copies it when it pairs. */
  installReach?(pluginId: string): ChannelReach | undefined;
}

/** #2035 §15.3 [automapal-orcie-be]: a room agent as the picker sees it. */
export interface ChatRoomAgent { readonly id: string; readonly name: string; readonly wakeable: boolean }
const nameKey = (s: string) => s.normalize("NFKC").toLowerCase();
/**
 * #2035 §15.3: who a guest line wakes. `{ agent }` names a wakeable agent (or falls to the default / last answerer);
 * `{ roster: true }` is `@Word` with no such agent, or no name and no default: nobody wakes and core sends the roster.
 */
export function pickChatAgent(text: string, agents: readonly ChatRoomAgent[], fallback: string | undefined): { agent: string } | { roster: true } {
  const t = nameKey(text.trimStart());
  const live = agents.filter((a) => a.wakeable && a.name.trim() !== "").map((a) => ({ id: a.id, key: nameKey(a.name) }))
    .sort((x, y) => [...y.key].length - [...x.key].length);
  const at = t.startsWith("@");
  const rest = at ? t.slice(1) : t;
  for (const a of live) {
    if (!rest.startsWith(a.key)) continue;
    const next = rest.slice(a.key.length, a.key.length + 1);
    if (at ? next === "" || /^[\s,:]$/u.test(next) : next === "," || next === ":") return { agent: a.id };
  }
  if (at && /^[^\s@]/u.test(rest)) return { roster: true };
  const f = fallback !== undefined && live.some((a) => a.id === fallback) ? fallback : undefined;
  return f !== undefined ? { agent: f } : { roster: true };
}
/** #2035 §15.3: core's roster text, in the workspace language (en or zh-CN). Only wakeable agents are named. */
export function chatRosterText(agents: readonly ChatRoomAgent[], defaultId: string | undefined, locale: string): string {
  const zh = locale.toLowerCase().startsWith("zh");
  const live = agents.filter((a) => a.wakeable);
  if (live.length === 0) return zh ? "这个聊天室里还没有智能体。" : "No agents in this room yet.";
  const names = live.map((a) => `${a.name}${a.id === defaultId ? (zh ? "（默认）" : " (default)") : ""}`);
  const eg = (live.find((a) => a.id !== defaultId) ?? live[0])!.name;
  return zh
    ? `这里没有这个名字的智能体。这个聊天室里的智能体：${names.join("、")}。请以名字开头，例如“@${eg} 你的问题”。`
    : `No agent by that name here. Agents in this room: ${names.join(", ")}. Start with a name, like "@${eg} your question".`;
}

/** #1794 §3.1 [automapal-orcie-be-4]: one `files[]` entry is `{key, name, size?, contentType?}` with a 1–512 character key. */
/**
 * Q159 (#2038 §6.2) [automapal-orcie-fe-2]: the provider a new binding takes for `cloudReach`: the entry's `cloud` label when the
 * install is saved in cloud mode, undefined otherwise (own mode, or an entry the cloud doesn't feed).
 */
export const installCloudReach = (reach: ChannelReach | undefined, entries: readonly PluginChatChannelEntry[] | undefined, channelId: string): string | undefined =>
  reach === "cloud" ? entries?.find((c) => c.id === channelId)?.cloud : undefined;
export const isDeliverFile = (f: unknown): f is PluginChannelDeliverFile => isObj(f)
  && typeof f.key === "string" && f.key.length >= 1 && f.key.length <= FL.keyChars && typeof f.name === "string"
  && (f.size === undefined || (Number.isSafeInteger(f.size) && (f.size as number) >= 0))
  && (f.contentType === undefined || typeof f.contentType === "string");

export interface ChannelBindingView {
  readonly bindingId: string; readonly channelId: string; readonly groupLabel: string;
  /** #2035 §15.1: absent on a `room` binding until it pairs. `agentId` is the default agent there, absent when it has none. */
  readonly conversationId?: string; readonly agentId?: string;
  readonly mode: ChannelMode; readonly agentIds?: readonly string[]; readonly grant: ChannelGrant; readonly senders: ChannelSenders; readonly state: ChannelBindingRow["state"];
  readonly broken?: "no_agent" | "no_room" | "cloud_bind"; readonly pairExpiresAt?: string; readonly hookAddress?: string; readonly lastDeliveryAt?: string;
  readonly deliveredToday: number; readonly refusedToday: number;
  readonly rules: Array<{ ruleId: string; rule: "allow" | "block"; label: string }>; readonly createdAt: string;
  /** #1794 §9: only when the channel's manifest entry has `files`. */
  readonly files?: ChannelBindingFilesView;
}

/**
 * #1794 §9 [automapal-orcie-be-4]: a binding's file settings as they apply: the owner's (or the defaults: in on, out off, 10 MB, no
 * let-in types) bounded by the manifest entry. Undefined when the entry has no `files`: the channel takes no files either way.
 */
export function filesOf(b: Pick<ChannelBindingRow, "files">, entry: Pick<PluginChatChannelEntry, "files"> | undefined): ChannelBindingFilesView | undefined {
  const m = entry?.files;
  if (!m) return undefined;
  const f = b.files;
  return {
    in: m.in && (f?.in ?? true), out: m.out && (f?.out ?? false),
    maxBytes: Math.min(f?.maxBytes ?? FL.bindingBytesDefault, m.maxBytes), letIn: f?.letIn ?? [],
  };
}

interface OpenRequest {
  readonly pluginId: string; readonly path: string; readonly bindingId?: string;
  readonly headers: Readonly<Record<string, string>>; readonly body: Buffer; readonly at: number; readonly bytes: number;
  verifies: number; verified: boolean; used: boolean;
  /** #2038 §5: opened from a cloud push whose envelope core checked; only `{type: "cloud"}` verifies it. */
  readonly cloud: boolean;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (t: number | undefined) => (t === undefined ? undefined : new Date(t).toISOString());
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const safeEq = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const label = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  return t && [...t].length <= max && !PLUGIN_UNSAFE_TEXT.test(t) ? t : undefined;
};
/** A vendor display name: control and bidi characters dropped, cut to `senderNameChars`. */
const guestName = (v: unknown): string => {
  const t = [...(typeof v === "string" ? v : "").replace(new RegExp(PLUGIN_UNSAFE_TEXT.source, "gu"), "").replace(/\s+/g, " ").trim()];
  const s = t.length > L.senderNameChars ? `${t.slice(0, L.senderNameChars - 1).join("")}…` : t.join("");
  return s || "guest";
};

export function createPluginChatChannels(deps: PluginChannelsDeps) {
  const { store } = deps;
  const now = () => (deps.now ? deps.now() : Date.now());
  const cap = deps.eventCap ?? L.eventRows;
  const keysCache = createJwksCache({ ...(deps.jwks ? { fetch: deps.jwks } : {}), now, audit: (k, d) => deps.audit(k, d) });
  const hmac = (purpose: string, v: string) => createHmac("sha256", deps.serverKey()).update(`${purpose}\n${v}`).digest("hex");
  const auditHash = (v: string) => hmac("channel-audit", v).slice(0, 8);
  const audit = (kind: string, detail: string) => { try { deps.audit(kind, detail); } catch { /* the audit never stops a delivery */ } };

  const bindingRef = (pid: string, installId: string, bid: string) => {
    const sub = createHmac("sha256", deps.serverKey()).update(BINDING_REF_PURPOSE).digest();
    return createHmac("sha256", sub).update(`${pid}\n${installId}\n${bid}`).digest("base64url");
  };
  /** §4: the sender's hash, also the second half of the guest id. */
  const senderHash = (bid: string, tenant: string, senderId: string) => hmac("channel-sender", `${bid}\n${tenant}\n${senderId}`).slice(0, 32);
  const guestId = (bid: string, hash: string) => `guest:${bid}:${hash}`;
  const keysOf = (event: string, message: string): ChannelKeys => ({ event: sha(`channel-event\n${event}`), message: sha(`channel-message\n${message}`) });
  const newCode = () => { const b = randomBytes(8); return `orcie-${[...b].map((x) => CROCKFORD[x & 31]).join("")}`; };

  // In memory: today's counters, the rate windows, the audited minute of duplicates and limits, and the open hook requests.
  const today = new Map<string, { day: number; delivered: number; refused: number }>();
  const bump = (bid: string, k: "delivered" | "refused") => {
    const d = Math.floor(now() / DAY);
    const c = today.get(bid);
    const v = c && c.day === d ? c : { day: d, delivered: 0, refused: 0 };
    v[k] += 1;
    today.set(bid, v);
  };
  const counts = (bid: string) => { const c = today.get(bid); return c && c.day === Math.floor(now() / DAY) ? c : { delivered: 0, refused: 0 }; };
  const windows = new Map<string, number[]>();
  const waitOf = (key: string, limit: number, span: number, t: number): number | undefined => {
    const w = (windows.get(key) ?? []).filter((x) => x > t - span);
    windows.set(key, w);
    return w.length >= limit ? Math.max(1, (w[0] as number) + span - t) : undefined;
  };
  const folded = new Map<string, { at: number; n: number }>();
  /** §4.6/§4.7: once a minute per key, with how many since the last line. */
  const foldAudit = (key: string, t: number, line: (n: number) => [string, string]) => {
    const f = folded.get(key);
    if (f && t - f.at < MINUTE) { f.n += 1; return; }
    const n = (f?.n ?? 0) + 1;
    folded.set(key, { at: t, n: 0 });
    const [k, d] = line(n);
    audit(k, d);
  };
  const requests = new Map<string, OpenRequest>();
  let requestBytes = 0;
  const dropRequest = (k: string, r: OpenRequest) => { requests.delete(k); requestBytes -= r.bytes; };
  const dropOld = (t: number) => { for (const [k, r] of requests) if (t - r.at > L.requestIdTtlMs) dropRequest(k, r); };
  let lastSweep = now();

  const entryOf = (grants: PluginGrants, channel: string) => grants.ports.channels?.find((c) => c.id === channel);
  const infoEntry = (pid: string, channel: string) => deps.pluginInfo(pid)?.channels.find((c) => c.id === channel);

  // ---- calls from the plugin ----

  /** §10: the `t:` `g:` `s:` prefixes that tell unknown sources apart. */
  const tags = (v: { t?: string; g?: string; s?: string }) =>
    (["t", "g", "s"] as const).filter((k) => v[k] !== undefined).map((k) => ` ${k}:${auditHash(v[k] as string)}`).join("");
  const refuse = (pid: string, bid: string | undefined, code: string, data?: Record<string, number>, tg = ""): never => {
    if (code === "rate_limited") foldAudit(`limited ${pid} ${bid ?? "-"}`, now(), (n) => ["channel.limited", `${pid} ${bid ?? "-"} ${n}`]);
    else { audit("channel.refused", `${pid} ${bid ?? "-"} ${code}${tg}`); if (bid) bump(bid, "refused"); }
    throw new PluginRpcError(code, data);
  };
  /** §10: a refused pairing is a `channel.paired` line. */
  const refusePair = (pid: string, bid: string | undefined, code: "bad_code" | "group_bound" | "pair_locked", tg: string): never => {
    audit("channel.paired", `${pid} ${bid ?? "-"} refused ${code}${tg}`);
    throw new PluginRpcError(code);
  };

  const granted = (ctx: PluginChannelsCtx, channel: string) =>
    ctx.running && ctx.registered.has(channel) ? entryOf(ctx.grants, channel) : undefined;

  const pair = (ctx: PluginChannelsCtx, p: Record<string, unknown>) => {
    const pid = ctx.pluginId;
    if (typeof p.channel !== "string" || typeof p.code !== "string" || !isChannelVendorId(p.tenant, L.tenantChars)
      || !isChannelVendorId(p.group, L.groupChars) || (p.groupLabel !== undefined && typeof p.groupLabel !== "string")) {
      throw new PluginRpcError("bad_params");
    }
    const tg = tags({ t: p.tenant as string, g: p.group as string });
    if (!granted(ctx, p.channel)) refuse(pid, undefined, "not_granted", undefined, tg);
    if (!store.tenants(pid).includes(p.tenant as string)) refuse(pid, undefined, "wrong_tenant", undefined, tg);
    const t = now();
    const fails = store.pairFails(pid, t - L.pairBadWindowMs - L.pairLockMs);
    // Locked for pairLockMs after the pairBadCodes-th bad code inside a window.
    for (let i = L.pairBadCodes - 1; i < fails.length; i++) {
      const last = fails[i] as number;
      if (last - (fails[i - L.pairBadCodes + 1] as number) <= L.pairBadWindowMs && t - last < L.pairLockMs) refusePair(pid, undefined, "pair_locked", tg);
    }
    const b = PLUGIN_CHANNEL_PAIR_CODE.test(p.code) ? store.byPairCode(pid, sha(p.code)) : undefined;
    if (!b || b.channelId !== p.channel || (b.pairExpiresAt ?? 0) <= t) { store.addPairFail(pid, t); refusePair(pid, undefined, "bad_code", tg); }
    const bid = (b as ChannelBindingRow).bindingId;
    const gl = p.groupLabel === undefined ? undefined : label(p.groupLabel, L.groupLabelChars);
    const pb = b as ChannelBindingRow;
    // Q159 §4.3 [automapal-orcie-fe-2]: a cloud binding pairs only the space the shared app pushed its code from.
    const space = pb.reach === "cloud" ? pendingSpace(bid, t) : undefined;
    if (pb.reach === "cloud" && space !== p.group) { store.addPairFail(pid, t); refusePair(pid, bid, "bad_code", tg); }
    // #2038 §6.2 [automapal-orcie-be]: only an entry the cloud may feed takes the install's `cloud` reach; any other pairs as `own`.
    // Q159 [automapal-orcie-fe-2]: a row that took its reach at create keeps it, so a cloud pairing always has its provider.
    const reach: ChannelReach = pb.reach ?? (entryOf(ctx.grants, p.channel)?.cloud !== undefined && deps.installReach?.(pid) === "cloud" ? "cloud" : "own");
    if (pb.mode === "room") {
      // #2035 §15.1 [automapal-orcie-be]: the room is made first and dropped again when the pair fails, so a refused pair keeps
      // no room and doesn't spend the code (the stores are separate connections, so this is the one transaction's compensation).
      const ids = [...(pb.agentIds ?? [])];
      const title = gl ?? (pb.groupLabel !== "" ? pb.groupLabel : `Chat group ${store.list(pid).filter((x) => x.mode === "room" && x.conversationId !== undefined).length + 1}`);
      const cid = deps.createChatRoom?.({ title, agentIds: ids, createdBy: pb.createdBy, channel: { pluginId: pid, bindingId: bid } });
      if (cid === undefined) throw new PluginRpcError("internal");
      let ok: "ok" | "group_bound" = "group_bound";
      try { ok = store.pair(bid, p.tenant as string, p.group as string, gl, { conversationId: cid, ...(ids[0] !== undefined ? { agentId: ids[0] } : {}) }, reach); }
      finally { if (ok !== "ok") try { deps.dropChatRoom?.(cid); } catch { /* the room stays empty; the pair is refused either way */ } }
      if (ok !== "ok") refusePair(pid, bid, "group_bound", tg);
      audit("channel.paired", `${pid} ${bid} ${cid} room ${pb.grant}${mark(reach)}${tg}`);
      return paired(pb, bindingRef(pid, ctx.installId, bid), space, tg);
    }
    if (store.pair(bid, p.tenant as string, p.group as string, gl, undefined, reach) !== "ok") refusePair(pid, bid, "group_bound", tg);
    audit("channel.paired", `${pid} ${bid} ${pb.conversationId} ${pb.agentId} ${pb.grant}${mark(reach)}${tg}`);
    return paired(pb, bindingRef(pid, ctx.installId, bid), space, tg);
  };

  // ---- Q159 (#2038 §4, §5) [automapal-orcie-fe-2]: cloud pairing ----

  const via = (b: Pick<ChannelBindingRow, "reach">) => (b.reach === "cloud" ? " via:cloud" : "");
  const mark = (reach: ChannelReach) => (reach === "cloud" ? " cloud" : "");
  /** The space a pair push named, per binding, until its plugin's `channel.pair` or `requestIdTtlMs` later. */
  const pending = new Map<string, { space: string; at: number }>();
  const pendingSpace = (bid: string, t: number) => {
    const v = pending.get(bid);
    pending.delete(bid);
    return v && t - v.at <= L.requestIdTtlMs ? v.space : undefined;
  };
  /** An own binding's answer now; a cloud one's once the cloud holds the space (§4.3). A refused bind leaves it broken. */
  const paired = (b: ChannelBindingRow, ref: string, space: string | undefined, tg: string) => {
    if (space === undefined) return { bindingRef: ref };
    return (async () => {
      store.update(b.bindingId, { cloudSpace: space, bindingRef: ref });
      let a: string;
      try { a = deps.cloud?.chatBind ? (await deps.cloud.chatBind(b.cloudProvider as string, space, ref)).kind : "cloud_unreachable"; }
      catch { a = "cloud_unreachable"; }
      audit("channel.cloud_bind", `${b.pluginId} ${b.bindingId} ${a}${tg}`);
      if (a !== "ok") {
        store.update(b.bindingId, { state: "broken", brokenReason: "cloud_bind" });
        throw new PluginRpcError("internal");
      }
      return { bindingRef: ref };
    })();
  };
  /**
   * §4.3: a pair push, delivered. The code must be a live cloud code of the push's provider, the body's space the envelope's and the
   * binding's entry must have a hook; then the space is held for the pair and the message goes to the plugin as a cloud request.
   */
  const pairFromCloud = async (claims: PushClaims, body: Buffer): Promise<void> => {
    let o: unknown;
    try { o = JSON.parse(body.toString("utf8")); } catch { o = undefined; }
    const code = isObj(o) ? o.code : undefined;
    const t = now();
    const b = isObj(o) && o.space === claims.space && typeof code === "string" && PLUGIN_CHANNEL_PAIR_CODE.test(code) ? store.byPairCodeAny(sha(code)) : undefined;
    const hook = b ? infoEntry(b.pluginId, b.channelId)?.hook : undefined;
    if (!b || b.reach !== "cloud" || b.state !== "pairing" || (b.pairExpiresAt ?? 0) <= t || b.cloudProvider !== claims.provider || hook === undefined) {
      audit("channel.cloud_push", `pair_refused ${claims.provider}${b ? ` ${b.pluginId} ${b.bindingId}` : ""}`);
      return;
    }
    pending.set(b.bindingId, { space: claims.space, at: t });
    const requestId = openRequest(b.pluginId, hook, b.bindingId, CLOUD_HEADERS, body, "cloud");
    await deps.callPlugin(b.pluginId, "hook.request", { path: hook, requestId, headers: { ...CLOUD_HEADERS }, body: body.toString("base64") });
    audit("channel.cloud_push", `pair_delivered ${b.pluginId} ${b.bindingId} via:cloud`);
  };
  const hasLiveCode = () => store.cloudLive(now()).codes > 0;
  const hasSharedBinding = () => store.cloudLive(now()).on > 0;
  /** §5: the intake's view of the binding holding a binding_ref. */
  const cloudBinding = (ref: string) => {
    const b = store.byBindingRef(ref);
    if (!b) return undefined;
    return {
      pluginId: b.pluginId, bindingId: b.bindingId, bindingRef: ref, reach: b.reach ?? ("own" as const), space: b.cloudSpace, state: b.state,
      hook: infoEntry(b.pluginId, b.channelId)?.hook,
    };
  };
  /** §4.1: registers a new code's hash with the cloud; a refusal clears the code and is the op's error. */
  const registerCode = async (b: ChannelBindingRow, pc: { code: string; expiresAt: string }) => {
    let a: string;
    const exp = Math.min(Math.floor(Date.parse(pc.expiresAt) / 1000), Math.floor(now() / 1000) + 600);
    try { a = deps.cloud?.chatCode ? (await deps.cloud.chatCode(b.cloudProvider as string, sha(pc.code), exp)).kind : "cloud_unreachable"; }
    catch { a = "cloud_unreachable"; }
    audit("channel.cloud_code", `${b.pluginId} ${b.bindingId} ${a}`);
    if (a === "ok") return;
    store.setPairCode(b.bindingId, sha(randomBytes(16).toString("hex")), now());
    throw new ChannelOpError(a === "too_many_codes" ? "too_many_codes" : a === "cloud_unreachable" ? "cloud_unreachable" : "cloud_refused", a === "too_many_codes" ? 429 : a === "cloud_unreachable" ? 503 : 502);
  };
  /** §4.3: tells the cloud to forget the space, with backoff, until it answers deleted or unknown. */
  const UNBIND_WAITS = deps.unbindWaitsMs ?? [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 6 * 60 * MINUTE];
  const later = deps.later ?? ((fn: () => void, ms: number) => { setTimeout(fn, ms).unref?.(); });
  const unbind = (b: ChannelBindingRow, tries = 0): Promise<void> => {
    if (b.cloudProvider === undefined || b.cloudSpace === undefined || !deps.cloud?.chatUnbind) return Promise.resolve();
    const go = async () => {
      let a: string;
      try { a = (await deps.cloud!.chatUnbind!(b.cloudProvider as string, b.cloudSpace as string)).kind; } catch { a = "cloud_unreachable"; }
      const done = a === "deleted" || a === "unknown";
      const wait = UNBIND_WAITS[tries];
      audit("channel.cloud_unbind", `${b.pluginId} ${b.bindingId} ${a}${done ? "" : wait === undefined ? " gave_up" : ` retry ${tries + 1}`}`);
      if (!done && wait !== undefined) later(() => { void unbind(b, tries + 1); }, wait);
    };
    return go();
  };

  const deliver = (ctx: PluginChannelsCtx, p: Record<string, unknown>) => {
    const pid = ctx.pluginId;
    const sender = p.sender;
    if (typeof p.channel !== "string" || !isChannelVendorId(p.tenant, L.tenantChars) || !isChannelVendorId(p.group, L.groupChars)
      || !isChannelVendorId(p.event, L.vendorIdChars) || !isChannelVendorId(p.message, L.vendorIdChars)
      || (p.thread !== undefined && !isChannelVendorId(p.thread, L.vendorIdChars)) || !isObj(sender)
      || !isChannelVendorId(sender.id, L.vendorIdChars) || typeof sender.name !== "string" || typeof p.text !== "string"
      || typeof p.mention !== "boolean" || (p.requestId !== undefined && typeof p.requestId !== "string")) {
      throw new PluginRpcError("bad_params");
    }
    const tenant = p.tenant as string, group = p.group as string;
    const tg = tags({ t: tenant, g: group });
    // §4.1
    const entry = granted(ctx, p.channel);
    if (!entry) return refuse(pid, undefined, "not_granted", undefined, tg);
    // §4.2
    if (!store.tenants(pid).includes(tenant)) return refuse(pid, undefined, "wrong_tenant", undefined, tg);
    // §4.3
    let b = store.find(pid, entry.id, tenant, group);
    if (!b || b.state === "pairing") return refuse(pid, undefined, "unbound_group", undefined, tg);
    if (b.state === "revoked") return refuse(pid, b.bindingId, "revoked");
    const bid = b.bindingId;
    // #2035 §15.2: an agent leaving never breaks a `room` binding; only the room going does.
    const isRoom = b.mode === "room";
    const bcid = b.conversationId ?? "";
    const why = !bcid || !deps.canPost(bcid) ? "no_room" : !isRoom && !deps.isAgentMember(bcid, b.agentId ?? "") ? "no_agent" : undefined;
    if (why && (b.state !== "broken" || b.brokenReason !== why)) {
      store.update(bid, { state: "broken", brokenReason: why });
      b = { ...b, state: "broken", brokenReason: why };
      audit("channel.binding", `${pid} ${bid} broken ${why} by core`);
    }
    if (b.state === "broken") return refuse(pid, bid, why ?? b.brokenReason ?? "no_room");
    // §4.4 (§3.4): a hook-backed entry's delivery needs a verified, unspent request of this binding.
    if (entry.hook !== undefined) {
      const t = now();
      const r = typeof p.requestId === "string" ? requests.get(p.requestId) : undefined;
      if (!r || r.pluginId !== pid || t - r.at > L.requestIdTtlMs || !r.verified || r.used) return refuse(pid, bid, "unverified");
      if (r.bindingId !== bid) return refuse(pid, bid, "wrong_binding");
      r.used = true;
    }
    // §4.5
    const sh = senderHash(bid, tenant, sender.id as string);
    const rule = store.rule(bid, sh);
    if (rule?.rule === "block") return refuse(pid, bid, "sender_blocked", undefined, tags({ s: sh }));
    if (b.senders === "listed" && rule?.rule !== "allow") return refuse(pid, bid, "sender_not_allowed", undefined, tags({ s: sh }));
    // §5
    const t = now();
    const keys = keysOf(p.event as string, p.message as string);
    const cid = bcid;
    const res = store.reserve(pid, bid, keys, t, cap);
    if (res.kind === "dup") {
      foldAudit(`dup ${bid}`, t, (n) => ["channel.duplicate", `${pid} ${bid} ${n}`]);
      return { seq: res.seq, thread: `${res.threadSeq}.${ctx.threadRef(cid, res.threadSeq)}`, duplicate: true as const };
    }
    if (res.kind === "pending") return refuse(pid, bid, "rate_limited", { retryAfterMs: 1000 });
    if (res.kind === "full") return refuse(pid, bid, "events_full", { retryAfterMs: Math.max(1000, lastSweep + CHANNEL_SWEEP_MS - t) });
    try {
      // §4.7
      const wait = [
        waitOf(`b ${bid}`, L.deliversPerBindingMinute, MINUTE, t), waitOf(`s ${bid} ${sh}`, L.deliversPerSenderMinute, MINUTE, t),
        waitOf(`i ${pid}`, L.deliversPerInstallMinute, MINUTE, t), waitOf(`d ${pid}`, L.deliversPerInstallDay, DAY, t),
      ].reduce<number | undefined>((m, w) => (w === undefined ? m : Math.max(m ?? 0, w)), undefined);
      if (wait !== undefined) refuse(pid, bid, "rate_limited", { retryAfterMs: wait });
      // §4.8
      const text = p.text as string;
      // #1794 §3.1 [automapal-orcie-be-4]: `empty` is no text and no files; names are guest text, so they count toward holds_secret.
      const files = p.files;
      if (files !== undefined && !Array.isArray(files)) refuse(pid, bid, "bad_file");
      const fs = (files ?? []) as unknown[];
      if (fs.length > FL.filesPerMessage) refuse(pid, bid, "too_many_files");
      if (!fs.every(isDeliverFile)) refuse(pid, bid, "bad_file");
      if (text.trim() === "" && fs.length === 0) refuse(pid, bid, "empty");
      if ([...text].length > L.deliverTextChars) refuse(pid, bid, "too_long");
      const bad = deps.checkText([text, ...(fs as PluginChannelDeliverFile[]).map((f) => f.name)].join("\n"));
      if (bad) refuse(pid, bid, bad);
      // §6.2: a vendor thread continues the room thread of its root while that is under 30 days old.
      const parentSeq = p.thread !== undefined
        ? store.messageThread(bid, keysOf("", p.thread as string).message, t - L.messageKeyTtlMs) : undefined;
      const info = deps.pluginInfo(pid);
      const pname = info?.name ?? ctx.name ?? pid;
      const senderName = `${guestName(sender.name)} (guest · ${pname} · ${b.groupLabel})`;
      // #2035 §15.3: in a `room` binding core picks the one agent the line wakes; an `agent` binding wakes its agent as before.
      let wakeAgent: string | null = isRoom ? null : b.agentId ?? null;
      let roster: ChatRoomAgent[] | undefined;
      if (isRoom) {
        const agents = [...(deps.roomAgents?.(cid) ?? [])];
        const last = parentSeq !== undefined ? deps.lastAnswerer?.(cid, parentSeq) : undefined;
        const live = (id: string | undefined) => (id !== undefined && agents.some((a) => a.id === id && a.wakeable) ? id : undefined);
        const pick = pickChatAgent(text, agents, live(last) ?? b.agentId);
        if ("agent" in pick) wakeAgent = pick.agent; else roster = agents;
      }
      const posted = deps.postGuest({
        binding: b, conversationId: cid, wakeAgent, senderId: guestId(bid, sh), senderName, text,
        ...(parentSeq !== undefined ? { parentSeq } : {}), entryLabel: entry.label, ...(fs.length > 0 ? { holdWake: true } : {}),
      });
      // #1794 §5 [automapal-orcie-be-4]: a held turn always wakes, after the files' wait or (on a throw below) at once.
      let filesWait: Promise<unknown> | void = undefined;
      try {
        store.settle(bid, keys, posted.seq, posted.threadSeq);
        store.addRoute(bid, posted.threadSeq, group, (p.thread as string | undefined) ?? (p.message as string), p.message as string);
        for (const k of [`b ${bid}`, `s ${bid} ${sh}`, `i ${pid}`, `d ${pid}`]) windows.get(k)?.push(t);
        store.update(bid, { lastDeliveryAt: t });
        bump(bid, "delivered");
        audit("channel.delivered", `${pid} ${bid} ${cid} ${posted.seq}${isRoom ? ` ${wakeAgent ?? "none"}` : ""}`);
        if (roster) try { deps.roster?.(pid, bid, cid, posted.threadSeq, chatRosterText(roster, b.agentId, deps.locale?.() ?? "en")); } catch { /* the line stays posted */ }
        if (fs.length > 0) filesWait = deps.filesIn?.(b, keys.message, fs as PluginChannelDeliverFile[], { seq: posted.seq, senderLabel: senderName });
      } finally { posted.wake?.(filesWait ?? undefined); }
      return { seq: posted.seq, thread: `${posted.threadSeq}.${ctx.threadRef(cid, posted.threadSeq)}` };
    } catch (e) {
      store.unreserve(bid, keys);
      throw e;
    }
  };

  const verify = async (ctx: PluginChannelsCtx, p: Record<string, unknown>): Promise<{ ok: true } | { ok: false; code: PluginHookVerifyCode }> => {
    const pid = ctx.pluginId;
    const cloud = isObj(p.scheme) && p.scheme.type === "cloud";
    const scheme = cloud ? undefined : parseScheme(p.scheme);
    if (cloud ? Object.keys(p.scheme as object).length !== 1 || p.slot !== undefined : typeof p.slot !== "string" || !scheme) throw new PluginRpcError("bad_params");
    if (typeof p.requestId !== "string") throw new PluginRpcError("bad_params");
    const t = now();
    const r = requests.get(p.requestId);
    if (!r || r.pluginId !== pid || t - r.at > L.requestIdTtlMs || r.verifies >= L.verifiesPerRequest) return { ok: false, code: "no_request" };
    r.verifies += 1;
    const fail = (code: PluginHookVerifyCode) => { audit("plugin.hook", `${pid} ${r.path} ${r.bindingId ?? "-"} 401 ${code}${r.cloud ? " via:cloud" : ""}`); return { ok: false as const, code }; };
    // #2038 §5: `cloud` passes only a request core opened from a checked push, and a pushed request passes nothing else.
    if (cloud || r.cloud) {
      if (!cloud || !r.cloud) return fail("bad_signature");
      r.verified = true;
      return { ok: true };
    }
    if (!scheme || typeof p.slot !== "string") throw new PluginRpcError("bad_params");
    // The binding's own slots on its hook, the install's slots on the install-wide hook.
    let value: string | undefined;
    const jwt = scheme.type === "jwt-rs256";
    if (r.bindingId !== undefined) {
      const b = store.byId(r.bindingId);
      const e = b ? entryOf(ctx.grants, b.channelId) : undefined;
      const def = e?.secrets?.find((s) => s.name === p.slot);
      // #1795 §14.2: never a key slot (§14.1); jwt-rs256 takes only an audience slot of an entry with `jwt`; hmac and token never take one.
      if (!b || !e || !def || def.key !== undefined || jwt !== isPluginAudienceSlot(def) || (jwt && !e.jwt)) return fail("secret_scope");
      const sealed = store.secret(b.bindingId, p.slot);
      if (sealed !== undefined) { try { value = openChannelSecret(deps.serverKey(), b.bindingId, p.slot, sealed); } catch { value = undefined; } }
    } else {
      if (!ctx.grants.secrets.includes(p.slot) || ctx.keySlots?.includes(p.slot)) return fail("secret_scope");
      if (jwt) return fail("secret_scope");
      value = deps.pluginSecret(pid, p.slot);
    }
    if (!value) return fail("no_secret");
    let code: PluginHookVerifyCode | undefined;
    if (scheme.type === "jwt-rs256") {
      const b = store.byId(r.bindingId!)!;
      const e = entryOf(ctx.grants, b.channelId)!;
      code = await keysCache.verify({
        installId: ctx.installId, pluginId: pid, jwt: e.jwt!, audience: value,
        header: r.headers[scheme.header.toLowerCase()], ...(scheme.prefix !== undefined ? { prefix: scheme.prefix } : {}),
      });
    } else code = check(scheme, r, value, t);
    if (code) return fail(code);
    r.verified = true;
    return { ok: true };
  };

  const check = (s: Exclude<PluginHookVerifyScheme, { type: "jwt-rs256" }>, r: OpenRequest, secret: string, t: number): PluginHookVerifyCode | undefined => {
    if (s.type === "token") {
      let got: string | undefined;
      if (s.header !== undefined) got = r.headers[s.header.toLowerCase()];
      else {
        try { const o = JSON.parse(r.body.toString("utf8")) as unknown; const v = isObj(o) ? o[s.field] : undefined; got = typeof v === "string" ? v : undefined; } catch { got = undefined; }
      }
      if (got === undefined) return "no_header";
      return safeEq(Buffer.from(sha(got), "hex"), Buffer.from(sha(secret), "hex")) && got.length === secret.length ? undefined : "bad_signature";
    }
    let sig = r.headers[s.header.toLowerCase()];
    if (sig === undefined) return "no_header";
    if (s.prefix !== undefined) { if (!sig.startsWith(s.prefix)) return "bad_signature"; sig = sig.slice(s.prefix.length); }
    let signed = r.body;
    if (s.signed !== "body") {
      const ts = s.timestampHeader !== undefined ? r.headers[s.timestampHeader.toLowerCase()] : undefined;
      if (ts === undefined) return "no_header";
      const n = Number(ts);
      if (!/^\d{1,16}$/.test(ts) || !Number.isSafeInteger(n)) return "stale";
      const ms = n > 1e11 ? n : n * 1000;
      if (Math.abs(t - ms) > L.timestampWindowMs) return "stale";
      signed = Buffer.concat([Buffer.from(`${ts}${s.signed === "timestamp.body" ? "." : ":"}`), r.body]);
    }
    const want = createHmac("sha256", secret).update(signed).digest();
    const got = Buffer.from(sig.trim(), s.encoding);
    return safeEq(got, want) ? undefined : "bad_signature";
  };

  const call = async (ctx: PluginChannelsCtx, method: string, params: unknown): Promise<unknown> => {
    const p = isObj(params) ? params : {};
    if (method === "channel.pair") return pair(ctx, p);
    if (method === "channel.deliver") return deliver(ctx, p);
    if (method === "hook.verify") return verify(ctx, p);
    throw new PluginRpcError("unknown_method");
  };

  // ---- hooks (plugin-routes) ----

  const isChannelHook = (pid: string, path: string) => (deps.pluginInfo(pid)?.channels ?? []).some((c) => c.hook === path);
  /** §3.4: a live binding's key on its entry's hook; anything else is a 404 before the plugin wakes. */
  const lookup = (pid: string, path: string, key: string) => {
    if (!PLUGIN_HOOK_KEY.test(key)) return undefined;
    const info = deps.pluginInfo(pid);
    const b = info ? store.byHookKey(pid, sha(key)) : undefined;
    if (!info || !b || (b.state !== "on" && b.state !== "pairing")) return undefined;
    if (info.channels.find((c) => c.id === b.channelId)?.hook !== path) return undefined;
    return { bindingId: b.bindingId, bindingRef: bindingRef(pid, info.installId, b.bindingId) };
  };
  /** A hook request's id for `hook.verify` (and, keyed, `channel.deliver`): a keyed request verifies with its binding's slots, an
   *  install-wide one with the install's (§3.4). Every open request counts against one cap, by count and bytes: past it the oldest go first. */
  const openRequest = (pid: string, path: string, bindingId: string | undefined, headers: Readonly<Record<string, string>>, body: Buffer, via: "hook" | "cloud" = "hook"): string => {
    const t = now();
    dropOld(t);
    const id = `rq_${randomBytes(9).toString("base64url")}`;
    const h: Record<string, string> = {};
    let bytes = body.length;
    for (const [k, v] of Object.entries(headers)) { h[k.toLowerCase()] = v; bytes += Buffer.byteLength(k) + Buffer.byteLength(v); }
    for (const [k, r] of requests) {
      if (requests.size < HOOK_REQUESTS_MAX && requestBytes + bytes <= HOOK_REQUEST_BYTES_MAX) break;
      dropRequest(k, r);
    }
    requests.set(id, { pluginId: pid, path, bindingId, headers: h, body, at: t, bytes, verifies: 0, verified: false, used: false, cloud: via === "cloud" && bindingId !== undefined });
    requestBytes += bytes;
    return id;
  };

  // ---- the owner's ops ----

  const viewOf = (b: ChannelBindingRow, hookAddress?: string): ChannelBindingView => {
    const c = counts(b.bindingId);
    const files = filesOf(b, infoEntry(b.pluginId, b.channelId));
    return {
      bindingId: b.bindingId, channelId: b.channelId, groupLabel: b.groupLabel,
      ...(b.conversationId !== undefined ? { conversationId: b.conversationId } : {}), ...(b.agentId !== undefined ? { agentId: b.agentId } : {}),
      mode: b.mode ?? "agent", ...(b.mode === "room" ? { agentIds: [...(b.agentIds ?? [])] } : {}),
      grant: b.grant, senders: b.senders, state: b.state, ...(b.state === "broken" && b.brokenReason ? { broken: b.brokenReason } : {}),
      ...(b.state === "pairing" && b.pairExpiresAt !== undefined ? { pairExpiresAt: iso(b.pairExpiresAt) } : {}),
      ...(hookAddress ? { hookAddress } : {}), ...(b.lastDeliveryAt !== undefined ? { lastDeliveryAt: iso(b.lastDeliveryAt) } : {}),
      deliveredToday: c.delivered, refusedToday: c.refused,
      rules: b.state === "revoked" ? [] : store.rules(b.bindingId).map((r) => ({ ruleId: r.ruleId, rule: r.rule, label: r.label })),
      createdAt: iso(b.createdAt) as string,
      ...(files ? { files } : {}),
    };
  };
  const installed = (pid: string) => { const i = deps.pluginInfo(pid); if (!i) throw new ChannelOpError("not_found", 404); return i; };
  /** A binding by id, of this plugin when one is named; revoked ones only when `revoked`. */
  const bindingOf = (pid: string | undefined, bid: string, revoked = false) => {
    const b = CHANNEL_BINDING_ID.test(bid) ? (pid === undefined ? store.byId(bid) : store.get(pid, bid)) : undefined;
    if (!b || (!revoked && b.state === "revoked")) throw new ChannelOpError("not_found", 404);
    return b;
  };
  const room = (cid: unknown, agentId: unknown) => {
    if (typeof cid !== "string" || !deps.canPost(cid)) throw new ChannelOpError("bad_room", 400);
    if (typeof agentId !== "string" || !deps.isAgentMember(cid, agentId)) throw new ChannelOpError("not_member", 400);
  };
  const hookKey = (pid: string, b: ChannelBindingRow, e: PluginChatChannelEntry) => {
    if (e.hook === undefined) return undefined;
    const key = randomBytes(16).toString("base64url");
    store.setHookKey(b.bindingId, sha(key));
    return `/plugins/${pid}/hook/${e.hook}/${key}`;
  };
  const pairCode = (bid: string) => {
    const code = newCode();
    const exp = now() + L.pairCodeTtlMs;
    store.setPairCode(bid, sha(code), exp);
    return { code, expiresAt: iso(exp) as string };
  };
  const putSecret = (b: ChannelBindingRow, e: PluginChatChannelEntry, slot: string, value: unknown) => {
    const def = e.secrets?.find((s) => s.name === slot);
    if (!def) throw new ChannelOpError("not_found", 404);
    if (typeof value !== "string" || value.length > SECRET_MAX) throw new ChannelOpError("bad_params", 400);
    // #1795 §14.1 [automapal-orcie-be-4]: a key slot holds `{clientId, privateKey, keyId?}` or nothing.
    if (def.key === "rs256" && value !== "" && !parseKey(value)) throw new ChannelOpError("bad_key", 400);
    // #1795 §14.1: an audience value is 1–255 printable ASCII ("" clears it).
    if (isPluginAudienceSlot(def) && value !== "" && (value.length > L.audienceChars || !/^[\x20-\x7e]+$/.test(value))) throw new ChannelOpError("bad_params", 400);
    store.setSecret(b.bindingId, slot, value === "" ? undefined : sealChannelSecret(deps.serverKey(), b.bindingId, slot, value));
  };

  const view = (pid: string) => {
    installed(pid);
    return {
      tenants: store.tenants(pid), bindings: store.list(pid).map((b) => viewOf(b)),
      audit: (deps.recentAudit?.(pid) ?? []).slice(0, 100),
      // §8: no adapter refuses guest turns yet (slice 3), so the list is empty.
      refusesGuests: [] as string[],
    };
  };
  const setTenants = (pid: string, tenants: unknown, who: string) => {
    installed(pid);
    if (!Array.isArray(tenants) || tenants.length > TENANTS_MAX || !tenants.every((t) => isChannelVendorId(t, L.tenantChars))) {
      throw new ChannelOpError("bad_tenant", 400);
    }
    const list = [...new Set(tenants as string[])];
    store.setTenants(pid, list);
    audit("channel.tenants", `${pid} ${list.length} by ${who}`);
    return view(pid);
  };
  const create = (pid: string, body: unknown, who: string) => {
    const info = installed(pid);
    const o = isObj(body) ? body : {};
    const e = typeof o.channelId === "string" ? info.channels.find((c) => c.id === o.channelId) : undefined;
    if (!e) throw new ChannelOpError("not_found", 404);
    // #1662 §8 [automapal-orcie-be-2]: no grant is discuss; execute only when the owner names it.
    const grant: ChannelGrant = o.grant === undefined ? "discuss" : (o.grant as ChannelGrant);
    if (grant !== "discuss" && grant !== "execute") throw new ChannelOpError("bad_params", 400);
    if (o.senders !== "all" && o.senders !== "listed") throw new ChannelOpError("bad_params", 400);
    const gl = label(o.groupLabel, L.groupLabelChars);
    if (!gl) throw new ChannelOpError("bad_label", 400);
    const tenants = store.tenants(pid);
    if (!tenants.length) throw new ChannelOpError("no_tenants", 400);
    if ((o.tenant === undefined) !== (o.group === undefined)) throw new ChannelOpError("bad_params", 400);
    const byHand = o.tenant !== undefined;
    // #2035 §15 [automapal-orcie-be]: no conversationId is a chat-room binding: pairing makes the room with the ticked agents.
    const isRoom = o.conversationId === undefined;
    if (isRoom) {
      const ids = o.agentIds;
      if (byHand || !Array.isArray(ids) || !ids.every((x) => typeof x === "string" && x !== "") || new Set(ids).size !== ids.length) throw new ChannelOpError("bad_params", 400);
    } else room(o.conversationId, o.agentId);
    if (byHand && (!isChannelVendorId(o.tenant, L.tenantChars) || !tenants.includes(o.tenant))) throw new ChannelOpError("bad_tenant", 400);
    if (byHand && !isChannelVendorId(o.group, L.groupChars)) throw new ChannelOpError("bad_params", 400);
    // Q159 §4: a cloud binding pairs through a code the shared app pushes; it never binds by hand.
    const provider = deps.cloudReach?.(pid, e.id);
    if (provider !== undefined && byHand) throw new ChannelOpError("bad_params", 400);
    const secrets = o.secrets === undefined ? {} : o.secrets;
    if (!isObj(secrets) || Object.keys(secrets).some((k) => !e.secrets?.some((s) => s.name === k))) throw new ChannelOpError("bad_params", 400);
    const row: ChannelBindingRow = {
      bindingId: randomBytes(16).toString("hex"), pluginId: pid, channelId: e.id,
      ...(byHand ? { tenant: o.tenant as string, group: o.group as string } : {}), groupLabel: gl,
      ...(isRoom ? { mode: "room" as const, agentIds: [...(o.agentIds as string[])] } : { mode: "agent" as const, conversationId: o.conversationId as string, agentId: o.agentId as string }), grant, senders: o.senders,
      state: byHand ? "on" : "pairing", createdBy: who, createdAt: now(), hasHookKey: false,
      ...(provider !== undefined ? { reach: "cloud" as const, cloudProvider: provider } : {}),
    };
    if (store.create(row) !== "ok") throw new ChannelOpError("taken", 409);
    for (const [k, v] of Object.entries(secrets)) putSecret(row, e, k, v);
    const pc = byHand ? undefined : pairCode(row.bindingId);
    const address = hookKey(pid, row, e);
    audit("channel.binding", `${pid} ${row.bindingId} created by ${who}${via(row)}`);
    const b = store.get(pid, row.bindingId) as ChannelBindingRow;
    return { binding: viewOf(b, address), ...(pc ?? {}) };
  };
  /** Q159 §4.1: create, and for a cloud binding its code registered with the cloud; a refused code revokes the new binding. */
  const createCloud = async (pid: string, body: unknown, who: string) => {
    const r = create(pid, body, who);
    const b = store.get(pid, r.binding.bindingId) as ChannelBindingRow;
    if (b.reach !== "cloud" || r.code === undefined) return r;
    try { await registerCode(b, { code: r.code, expiresAt: r.expiresAt as string }); }
    catch (e) { await revoke(pid, b.bindingId, who); throw e; }
    return r;
  };
  /**
   * #1794 §9 [automapal-orcie-be-4]: the `files` part of a PATCH, checked whole before anything is stored. A way the manifest lacks
   * can't be turned on; the cap is 1 KB to the manifest's; `letIn` names only held types (§4.2 step 4). The route is owner-only behind
   * the two-step, which is what turning `out` on needs. Audit (§8): `files_in on|off`, `files_out on|off`, `file_cap <bytes>`, `types <list>`.
   */
  const filesPatch = (b: ChannelBindingRow, v: unknown, changes: string[]): ChannelBindingFiles => {
    const entry = infoEntry(b.pluginId, b.channelId);
    const cur = filesOf(b, entry);
    if (!cur || !entry?.files || !isObj(v)) throw new ChannelOpError("bad_params", 400);
    if (Object.keys(v).some((k) => !["in", "out", "maxBytes", "letIn"].includes(k))) throw new ChannelOpError("bad_params", 400);
    for (const k of ["in", "out"] as const) {
      if (v[k] !== undefined && typeof v[k] !== "boolean") throw new ChannelOpError("bad_params", 400);
      if (v[k] === true && !entry.files[k]) throw new ChannelOpError("bad_params", 400);
    }
    const mb = v.maxBytes;
    if (mb !== undefined && (!Number.isSafeInteger(mb) || (mb as number) < FL.maxBytesMin || (mb as number) > entry.files.maxBytes)) throw new ChannelOpError("bad_params", 400);
    let letIn: string[] | undefined;
    if (v.letIn !== undefined) {
      if (!Array.isArray(v.letIn) || v.letIn.some((t) => typeof t !== "string")) throw new ChannelOpError("bad_params", 400);
      letIn = [...new Set((v.letIn as string[]).map(channelFileMediaType))].sort();
      if (letIn.some((t) => !(PLUGIN_CHANNEL_FILE_TYPES.held as readonly string[]).includes(t))) throw new ChannelOpError("bad_params", 400);
    }
    const next: ChannelBindingFiles = {
      in: (v.in as boolean | undefined) ?? cur.in, out: (v.out as boolean | undefined) ?? cur.out,
      maxBytes: (mb as number | undefined) ?? b.files?.maxBytes ?? FL.bindingBytesDefault, letIn: letIn ?? [...cur.letIn],
    };
    if (next.in !== cur.in) changes.push(`files_in ${next.in ? "on" : "off"}`);
    if (next.out !== cur.out) changes.push(`files_out ${next.out ? "on" : "off"}`);
    if (mb !== undefined && mb !== cur.maxBytes) changes.push(`file_cap ${mb}`);
    if (letIn && letIn.join(",") !== cur.letIn.join(",")) changes.push(`types ${letIn.length ? letIn.join(",") : "none"}`);
    return next;
  };
  const patch = (pid: string, bid: string, body: unknown, who: string) => {
    installed(pid);
    const b = bindingOf(pid, bid);
    const o = isObj(body) ? body : {};
    const changes: string[] = [];
    if (o.grant !== undefined && o.grant !== "discuss" && o.grant !== "execute") throw new ChannelOpError("bad_params", 400);
    if (o.senders !== undefined && o.senders !== "all" && o.senders !== "listed") throw new ChannelOpError("bad_params", 400);
    const gl = o.groupLabel === undefined ? undefined : label(o.groupLabel, L.groupLabelChars);
    if (o.groupLabel !== undefined && !gl) throw new ChannelOpError("bad_label", 400);
    if (o.grant !== undefined && o.grant !== b.grant) changes.push(`grant ${o.grant}`);
    if (o.senders !== undefined && o.senders !== b.senders) changes.push(`senders ${o.senders}`);
    if (gl !== undefined && gl !== b.groupLabel) changes.push("label");
    const files = o.files === undefined ? undefined : filesPatch(b, o.files, changes);
    // #2035 §15.2 [automapal-orcie-frontend]: "Make default", a paired room binding only, to an agent in its room.
    let agentId: string | undefined;
    if (o.agentId !== undefined) {
      const cid = b.mode === "room" ? b.conversationId : undefined;
      if (!cid || typeof o.agentId !== "string" || !(deps.roomAgents?.(cid) ?? []).some((a) => a.id === o.agentId)) throw new ChannelOpError("bad_params", 400);
      if (o.agentId !== b.agentId) { agentId = o.agentId; changes.push(`default ${agentId}`); }
    }
    store.update(bid, {
      ...(agentId !== undefined ? { agentId } : {}),
      ...(o.grant !== undefined ? { grant: o.grant as ChannelGrant } : {}), ...(o.senders !== undefined ? { senders: o.senders as ChannelSenders } : {}),
      ...(gl !== undefined ? { groupLabel: gl } : {}), ...(files ? { files } : {}),
    });
    if (changes.length) audit("channel.binding", `${pid} ${bid} ${changes.join(" ")} by ${who}`);
    return viewOf(store.get(pid, bid) as ChannelBindingRow);
  };
  /** §9 (the slice 2 part): the row and its keys go and the plugin is told; only a plugin remove labels the room's lines "(channel removed)". */
  const revoke = async (pid: string | undefined, bid: string, who: string, pluginRemoved = false) => {
    const b = bindingOf(pid, bid, true);
    if (b.state === "revoked") return;
    if (!store.revoke(b.bindingId, who, now())) return;
    audit("channel.revoked", `${b.pluginId} ${b.bindingId} by ${who}${via(b)}`);
    if (b.reach === "cloud") void unbind(b).catch(() => undefined);
    deps.oauthDrop?.(b.pluginId, b.bindingId);
    try { deps.filesRevoked?.(b.bindingId); } catch { /* the held-file sweep catches up */ }
    if (pluginRemoved) { try { deps.markChannelRemoved(b.bindingId); } catch { /* the badge catches up on reload */ } }
    const info = deps.pluginInfo(b.pluginId);
    if (info) {
      try { await deps.callPlugin(b.pluginId, "channel.unbound", { bindingRef: bindingRef(b.pluginId, info.installId, b.bindingId) }); } catch { /* best effort */ }
    }
  };
  const pairAgain = (pid: string, bid: string, who: string) => {
    installed(pid);
    const b = bindingOf(pid, bid);
    if (b.state !== "pairing") throw new ChannelOpError("not_found", 404);
    const pc = pairCode(b.bindingId);
    audit("channel.binding", `${pid} ${bid} code by ${who}`);
    return pc;
  };
  /** Q159 §4.1: pairAgain, with the new code registered for a cloud binding (a refusal leaves the binding with no live code). */
  const pairAgainCloud = async (pid: string, bid: string, who: string) => {
    const pc = pairAgain(pid, bid, who);
    const b = bindingOf(pid, bid);
    if (b.reach === "cloud") await registerCode(b, pc);
    return pc;
  };
  const newHookKey = (pid: string, bid: string, who: string) => {
    const info = installed(pid);
    const b = bindingOf(pid, bid);
    const e = info.channels.find((c) => c.id === b.channelId);
    if (!e || e.hook === undefined || b.state === "broken") throw new ChannelOpError("not_found", 404);
    const hookAddress = hookKey(pid, b, e) as string;
    audit("channel.binding", `${pid} ${bid} hook-key by ${who}`);
    return { hookAddress };
  };
  const addSender = (pid: string | undefined, bid: string, body: unknown, who: string) => {
    const b = bindingOf(pid, bid);
    const o = isObj(body) ? body : {};
    if (o.rule !== "allow" && o.rule !== "block") throw new ChannelOpError("bad_params", 400);
    const lb = label(o.label, L.senderNameChars);
    if (!lb) throw new ChannelOpError("bad_label", 400);
    let hash: string;
    if (o.guestId !== undefined && o.senderId === undefined) {
      const m = typeof o.guestId === "string" ? GUEST_ID.exec(o.guestId) : null;
      if (!m || m[1] !== b.bindingId) throw new ChannelOpError("bad_params", 400);
      hash = m[2] as string;
    } else if (o.senderId !== undefined && o.guestId === undefined && b.tenant !== undefined && isChannelVendorId(o.senderId, L.vendorIdChars)) {
      hash = senderHash(b.bindingId, b.tenant, o.senderId);
    } else throw new ChannelOpError("bad_params", 400);
    store.setRule(b.bindingId, { ruleId: randomBytes(9).toString("base64url"), senderHash: hash, rule: o.rule, label: lb, createdBy: who, createdAt: now() });
    audit("channel.sender", `${b.pluginId} ${b.bindingId} s:${auditHash(hash)} ${o.rule} by ${who}`);
    return viewOf(store.byId(b.bindingId) as ChannelBindingRow);
  };
  const dropSender = (pid: string, bid: string, ruleId: string, who: string) => {
    const b = bindingOf(pid, bid);
    const r = CHANNEL_RULE_ID.test(ruleId) ? store.dropRule(bid, ruleId) : undefined;
    if (!r) throw new ChannelOpError("not_found", 404);
    audit("channel.sender", `${pid} ${bid} s:${auditHash(r.senderHash)} cleared by ${who}`);
    return viewOf(b);
  };
  const setSecret = (pid: string, bid: string, slot: string, value: unknown, who: string) => {
    const info = installed(pid);
    const b = bindingOf(pid, bid);
    const e = info.channels.find((c) => c.id === b.channelId);
    if (!e) throw new ChannelOpError("not_found", 404);
    putSecret(b, e, slot, value);
    deps.oauthDrop?.(pid, bid);
    audit("channel.binding", `${pid} ${bid} secret ${slot} by ${who}`);
  };
  const roomChannels = (cid: string) => ({
    channels: store.inConversation(cid).filter((b) => b.state !== "revoked").map((b) => ({
      bindingId: b.bindingId, pluginId: b.pluginId, pluginName: deps.pluginInfo(b.pluginId)?.name ?? b.pluginId, groupLabel: b.groupLabel, state: b.state,
      // #2035 §15.6 [automapal-orcie-frontend]: the room page's badge and default mark.
      mode: b.mode ?? "agent", ...(b.mode === "room" && b.agentId ? { agentId: b.agentId } : {}),
    })),
  });
  /** Plugin remove: every binding revoked "by plugin remove", then every row dropped. */
  const removePlugin = (pid: string) => {
    // revoke's store, audit and badge work is synchronous; only the plugin's `channel.unbound` is left in flight.
    for (const b of store.list(pid)) if (b.state !== "revoked") void revoke(pid, b.bindingId, "plugin remove", true).catch(() => undefined);
    store.drop(pid);
    keysCache.drop(pid);
  };
  const sweep = () => { const t = now(); lastSweep = t; store.sweep(t); dropOld(t); };
  /** #1662 §7.3 [automapal-orcie-be]: a binding's own sealed slot, for its plugin's `fetch` during a `channel.reply`; only while it is on. */
  const bindingSecret = (pid: string, bid: string, slot: string): string | undefined => {
    const b = store.byId(bid);
    if (!b || b.pluginId !== pid || b.state !== "on") return undefined;
    // #1795 §14.1: an audience slot is never a `fetch` placeholder.
    const def = deps.pluginInfo(pid)?.channels.find((c) => c.id === b.channelId)?.secrets?.find((s) => s.name === slot);
    if (def && isPluginAudienceSlot(def)) return undefined;
    const sealed = store.secret(bid, slot);
    if (sealed === undefined) return undefined;
    try { return openChannelSecret(deps.serverKey(), bid, slot, sealed); } catch { return undefined; }
  };

  /**
   * #2035 §15.2 [automapal-orcie-be]: an agent left a chat room. Where it was a live `room` binding's default, the earliest-added
   * agent still in the room (`remaining`, in member order) takes over, or none. Audited `channel.binding <pid> <bid> default <id|none>`.
   */
  const agentLeft = (conversationId: string, agentId: string, remaining: readonly string[]) => {
    for (const b of store.inConversation(conversationId)) {
      if (b.mode !== "room" || b.state === "revoked" || b.agentId !== agentId) continue;
      const next = remaining.find((x) => x !== agentId);
      store.update(b.bindingId, { agentId: next ?? null });
      audit("channel.binding", `${b.pluginId} ${b.bindingId} default ${next ?? "none"}`);
    }
  };

  return {
    call, isChannelHook, lookup, openRequest, view, setTenants, create, patch, revoke, pairAgain, newHookKey, addSender, dropSender,
    setSecret, roomChannels, removePlugin, sweep, bindingSecret, agentLeft,
    createCloud, pairAgainCloud, pairFromCloud, hasLiveCode, hasSharedBinding, cloudBinding,
    /** For tests and the room's guest id: the guest id of a sender. */
    guestIdOf: (bid: string, tenant: string, senderId: string) => guestId(bid, senderHash(bid, tenant, senderId)),
    /** #1794 [automapal-orcie-be-4]: the binding's handle as `channel.deliver` gives it, for `channel.file_get`; undefined once uninstalled. */
    refOf: (b: ChannelBindingRow) => { const info = deps.pluginInfo(b.pluginId); return info ? bindingRef(b.pluginId, info.installId, b.bindingId) : undefined; },
    /** #1794 [automapal-orcie-be-4]: the binding's file settings under its approved manifest entry (files off: undefined). */
    filesOfBinding: (b: ChannelBindingRow) => filesOf(b, infoEntry(b.pluginId, b.channelId)),
    /** #1794 [automapal-orcie-be-4]: the approved manifest entry's `files`, if any. */
    manifestFiles: (pid: string, channelId: string) => infoEntry(pid, channelId)?.files,
    /** #1794 §4.3 [automapal-orcie-be-4]: a live binding by id, of `pid` when one is named; else ChannelOpError not_found (404). */
    binding: (pid: string | undefined, bid: string) => bindingOf(pid, bid),
  };
}
export type PluginChatChannels = ReturnType<typeof createPluginChatChannels>;

/** §3.4: a `hook.verify` scheme, or undefined when malformed. */
function parseScheme(v: unknown): PluginHookVerifyScheme | undefined {
  if (!isObj(v)) return undefined;
  const hdr = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9-]{1,64}$/.test(x);
  const prefixOk = (x: unknown) => x === undefined || (typeof x === "string" && x.length <= 32 && !PLUGIN_UNSAFE_TEXT.test(x));
  if (v.type === "jwt-rs256") {
    if (!hdr(v.header) || !prefixOk(v.prefix) || Object.keys(v).some((k) => !["type", "header", "prefix"].includes(k))) return undefined;
    return { type: "jwt-rs256", header: v.header as string, ...(typeof v.prefix === "string" ? { prefix: v.prefix } : {}) };
  }
  if (v.type === "token") {
    if (hdr(v.header) && v.field === undefined) return { type: "token", header: v.header as string };
    if (typeof v.field === "string" && /^[A-Za-z0-9_]{1,64}$/.test(v.field) && v.header === undefined) return { type: "token", field: v.field };
    return undefined;
  }
  if (v.type !== "hmac-sha256" || !hdr(v.header) || (v.encoding !== "hex" && v.encoding !== "base64")) return undefined;
  if (v.signed !== "body" && v.signed !== "timestamp.body" && v.signed !== "timestamp:body") return undefined;
  if (v.prefix !== undefined && (typeof v.prefix !== "string" || v.prefix.length > 32 || PLUGIN_UNSAFE_TEXT.test(v.prefix))) return undefined;
  if (v.timestampHeader !== undefined && !hdr(v.timestampHeader)) return undefined;
  if (v.signed !== "body" && v.timestampHeader === undefined) return undefined;
  return {
    type: "hmac-sha256", header: v.header as string, encoding: v.encoding, signed: v.signed,
    ...(typeof v.prefix === "string" ? { prefix: v.prefix } : {}), ...(typeof v.timestampHeader === "string" ? { timestampHeader: v.timestampHeader } : {}),
  };
}
