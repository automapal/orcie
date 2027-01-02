// #1440 slice 2 [automapal-orcie-be]: the plugin supervisor (docs/design/plugin-host.md §3, §4, §7). It starts each enabled plugin
// through a PluginProcessFactory, speaks JSON-RPC to it, registers its notify channels with the notifier, restarts it with backoff,
// caps its stderr, computes personRefs, sends `person.forget` (queued when the plugin can't take it), and owns the session-bound
// "Link my account" state. A plugin never sees a person id, a session or a cookie.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_API_VERSION, PLUGIN_LIMITS, PLUGIN_SIGNIN_CHECK_REASONS, PLUGIN_SIGNIN_CHECK_TIMEOUT_MS, pluginApiHasSigninCheck,
  type PluginSigninCheckReason, type PluginGrants, type PluginNotifyEntry, type PluginToolDecl } from "@orcie/contract";
import type { AuditLog, MemberNotification, NotificationPrefs, PluginProcess, PluginProcessFactory, PluginStore } from "../ports.js";
import type { Notifier } from "./notifications.js";
import type { ChannelReplyHost, ChannelReplyRequest, ChannelReplyResult } from "./channel-replies.js";
import { buildPluginChannel, pluginChannelId } from "./plugin-channel.js";
import { createPluginRpc, PluginRpcError, type PluginRpcPeer } from "./plugin-rpc.js";
import { httpsHost } from "./vault-egress.js";
import type { PluginChannelsCtx } from "./plugin-chat-channels.js";

/** One installed plugin as the supervisor needs it: the owner's grants, never the manifest's wishes alone. */
export interface InstalledPlugin {
  readonly pluginId: string;
  readonly packageDir: string;
  readonly entry: string;
  readonly grants: PluginGrants;
  /** #1440 slice 3: the hosts each granted secret slot may go to (the manifest's `secrets[].hosts`, as the owner approved them). A slot
   *  named here but not in `grants.secrets` is never filled. #1440 slice 3b [automapal-orcie-be]: a `"url": true` slot has no hosts and
   *  `urlHost`, the host the owner approved for its URL; `fetch` reaches it only as the whole URL `{{secret:NAME}}`. */
  readonly secretSlots?: readonly { readonly name: string; readonly hosts: readonly string[]; readonly urlHost?: string; readonly key?: true }[];
  /** #1601 §3.3 [automapal-orcie-be-2]: the manifest's `name`, for a `self` post's sender name (else the id). */
  readonly name?: string;
  /** #1601 §4 [automapal-orcie-be-3]: the manifest's tools, as the owner approved them. A `register {port:"tools"}` names one of these. */
  readonly tools?: readonly PluginToolDecl[];
}

/** #1601 §4.3 [automapal-orcie-be-3]: who is calling a plugin tool, and from where. */
export interface PluginToolCallCtx {
  readonly agentId: string;
  readonly personId?: string;
  readonly conversationId?: string;
  /** The thread the turn is in (its first post's seq), if any. */
  readonly threadSeq?: number;
  /** §4.5: the "Answer its own messages" tick let this call skip who and approval, so it must go to the origin thread, within limits. */
  readonly reply?: boolean;
}
export type PluginToolResult = { text: string } | { error: { code: string; message?: string } };

/** #1601 §3 [automapal-orcie-be-2]: what `messages.post` needs from the rooms. Unset: `messages.post` answers `not_implemented`. */
export interface PluginMessagesDeps {
  /** Whether a post may go to this conversation now (it exists, isn't a mirror or a DM); with `personId`, also whether that person
   *  could post there themselves, by the member POST's check. */
  canPost(conversationId: string, personId?: string): boolean;
  /** Whether `seq` is a top-level post of the conversation (a thread's first line). */
  isThread(conversationId: string, seq: number): boolean;
  /** The member POST's text check: undefined if the text is fine, else `too_long` or `holds_secret`. */
  checkText(text: string): "too_long" | "holds_secret" | undefined;
  /** The current people's ids, to map a personRef back. */
  personIds(): readonly string[];
  /** Appends the post (always tainted, senderRole "member") and wakes the room's agents; returns its seq. */
  post(m: { conversationId: string; parentSeq?: number; text: string; senderId: string; senderName: string; viaPlugin: string;
    viaPluginName: string; personId?: string }): number;
}

/** One plugin's `fetch` (adapters/plugin-fetch.ts): the RPC params in, `{status, headers, body}` out, a refusal a PluginRpcError. */
export type PluginFetcher = (params: unknown) => Promise<unknown>;

export type PluginStatus = "stopped" | "starting" | "running" | "failing" | "disabled";

export const PLUGIN_RESTART = { firstMs: 1000, maxMs: 5 * 60_000, failCrashes: 5, failWindowMs: 10 * 60_000 } as const;
/** §4: stderr and `log` share 64 KB a minute; the rolling log keeps the last 256 KB. */
export const PLUGIN_STDERR = { bytesPerMinute: 64 * 1024, keepBytes: 256 * 1024 } as const;
/** §4 `kv.*`: a key is 1–256 UTF-8 bytes. A `kv.put` that would take the plugin's total over `PLUGIN_LIMITS.kvBytes` is `kv_full`. */
export const PLUGIN_KV = { keyBytes: 256 } as const;
export const LINK_STATE = { ttlMs: 10 * 60_000, max: 1000 } as const;
const PERSON_REF_PURPOSE = "orcie-plugin-person-ref/v1";
const THREAD_REF_PURPOSE = "orcie-plugin-thread-ref/v1";
const AGENT_REF_PURPOSE = "orcie-plugin-agent-ref/v1";
const BINDING_REF_PURPOSE = "orcie-plugin-binding-ref/v1";
/** §3.3: a `self` post's name is the manifest name cut to this many code points ("…" included). */
const PLUGIN_NAME_CHARS = 40;
export const pluginSenderName = (name: string): string => {
  const cps = [...name.replace(/\s+/g, " ").trim()];
  return cps.length > PLUGIN_NAME_CHARS ? `${cps.slice(0, PLUGIN_NAME_CHARS - 1).join("")}…` : cps.join("");
};
/** A stderr line longer than this is written as its own record, so one endless line can't stay buffered. */
const STDERR_LINE_MAX = 4096;

/** Control characters (C0, DEL, C1), the line and paragraph separators, and bidi controls: written as \uXXXX. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\\]/g;
/** One plugin record as one log line: a backslash and every unsafe character escaped, so a plugin can never start a new line,
 *  move the cursor, or write a line that looks like the host's own `[orcie: ...]` lines. Exported for the test. */
export function escapeLogText(text: string): string {
  return text.replace(UNSAFE, (c) => (c === "\\" ? "\\\\" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
}

export interface PluginHostDeps {
  readonly notifier: Notifier;
  readonly prefs: NotificationPrefs;
  readonly store: PluginStore;
  readonly serverKey: { load(create: boolean): Buffer | undefined };
  readonly audit: AuditLog;
  readonly now: () => Date;
  readonly processes: PluginProcessFactory;
  /** #1440 slice 3: builds a plugin's `fetch`. Called once per added plugin, so its 60-a-minute limit outlives a restart. Unset: `fetch`
   *  answers `not_implemented`. */
  readonly fetcher?: (p: InstalledPlugin) => PluginFetcher;
  readonly messages?: PluginMessagesDeps;
  /** #1662 slice 2 [automapal-orcie-be-2]: `channel.pair`, `channel.deliver` and `hook.verify`; unset, they answer `not_implemented`. */
  readonly channels?: {
    call(ctx: PluginChannelsCtx, method: string, params: unknown): Promise<unknown>;
    /** On remove: every binding revoked "by plugin remove", then its rows dropped. */
    removePlugin(pluginId: string): void;
  };
  /** #1795 §14.3 [automapal-orcie-be-4]: `oauth.token`; unset, it answers `not_implemented`. `drop` forgets cached tokens. */
  readonly oauth?: {
    token(pluginId: string, params: unknown, scope?: { readonly bindingId: string; readonly channelId: string }): Promise<unknown>;
    drop(pluginId: string, bindingId?: string): void;
  };
  /** Q150c (#2038 §6.1) [automapal-orcie-fe-3]: `cloud.call`; unset, it answers `not_implemented`. */
  readonly cloudCall?: (pluginId: string, params: unknown, scope?: { readonly bindingId: string; readonly channelId: string }) => Promise<unknown>;
  /** Q150c: true for a shared-mode binding, whose `channel.reply` then carries `mode: "cloud"`. Unset: never (own mode). */
  readonly isSharedScope?: (pluginId: string, scope: { readonly bindingId: string; readonly channelId: string }) => boolean;
}

export interface PluginHost {
  /** Adds an installed plugin and starts it unless `enabled` is false. */
  add(p: InstalledPlugin, enabled?: boolean): void;
  /** Adds the plugin disabled, or replaces an added one's definition (a new version): stopped, then disabled until `start`. */
  set(p: InstalledPlugin): void;
  start(pluginId: string): void;
  /** Resolves once the current run has said `ready`; rejects if that run exits or is stopped first, or if none is running. */
  ready(pluginId: string): Promise<void>;
  /** Stops it and takes its channels out; members' on/off choices stay. */
  disable(pluginId: string): void;
  /** Disable, then drop its channels' choices, its forget queue, its kv and its install id (§7). */
  remove(pluginId: string): void;
  stopAll(): void;
  status(pluginId: string): PluginStatus | undefined;
  /** HMAC(serverKey-derived key, pluginId, install id, personId), base64url (§4). */
  personRef(pluginId: string, personId: string): string;
  /** Sends `person.forget` to every installed plugin, queueing it where the plugin can't take it now. Never throws. */
  forgetPerson(personId: string): Promise<void>;
  /** Whether "Link my account" applies to this full channel id (a granted `link: true` notify entry of a running plugin). */
  linkable(channelId: string): boolean;
  linkBegin(o: { channelId: string; sessionKey: string; personId: string }): Promise<{ url: string }>;
  /**
   * The callback. `channelId` is where the page lands (`?link=`): the state's channel, else the plugin's first `link: true` entry.
   * Core's codes are `state_expired`, `state_used`, `other_session` (no session, or not the one that began) and `plugin_unavailable`.
   * Any other code is the plugin's, and one outside `[a-z0-9_]{1,32}` becomes `plugin_error`.
   */
  linkComplete(o: { pluginId: string; sessionKey?: string; personId?: string; query: string }): Promise<{ channelId: string } & ({ ok: true } | { ok: false; code: string })>;
  /** `{linked}` for a granted `link: true` notify entry (running or not), else undefined: GET /api/me/notifications' `link`. */
  linkInfo(channelId: string, personId: string): { linked: boolean } | undefined;
  linkForget(o: { channelId: string; personId: string }): Promise<void>;
  /** The plugin's rolling stderr log (local only, never in the audit). */
  stderrLog(pluginId: string): string;
  /**
   * #1440 [automapal-orcie-be-4]: the plugins whose current run said `ready`, each with the `signin` and `hooks` entries it
   * registered (the owner's granted label and maxBody, never the plugin's own) and a `call` into that run. A call after the run
   * ends or restarts fails with `closed`, so a route never reaches a newer run it didn't look up.
   */
  mounted(): MountedRun[];
  /** #1662 slice 2 [automapal-orcie-be-2]: a call into the plugin's current run; `closed` when it isn't running. */
  callPlugin(pluginId: string, method: string, params: unknown): Promise<unknown>;
  /**
   * #1632 slice 2 [automapal-orcie-be-4]: every granted `signin` entry of an added plugin the owner hasn't disabled, with the granted
   * label. `ok` when the current run said `ready` and registered it; otherwise (starting, stopped, failing, never registered) `unavailable`.
   */
  signinSources(): PluginSigninSource[];
  /**
   * #1601 §4.3 [automapal-orcie-be-3]: sends `tool.call {name, input, call:{agent, person?, thread?}}` to the current run (30 s). A run
   * that isn't live, or didn't register the tool, is `stopped`; so is one that ends mid-call. With `reply`, §4.5: the turn must be in a
   * thread this install started (or its target thread), else `not_origin`; over 5 a thread in 10 minutes or 200 a day, `reply_limited`.
   * The result is the plugin's answer as it came (the caller checks its shape and size); a refusal is a PluginRpcError.
   */
  callTool(pluginId: string, name: string, input: Record<string, unknown>, ctx: PluginToolCallCtx): Promise<unknown>;
  /** #1662 [automapal-orcie-be]: a binding as its plugin sees it, HMAC(server key, install id, binding id), base64url (design §2). */
  bindingRef(pluginId: string, bindingId: string): string;
  /**
   * #1662 §7: sends `channel.reply {bindingRef, group, replyTo, threadRef, text, key}` (30 s). One reply per plugin at a time, so the
   * binding in scope for `fetch` (§7.3) is exactly the one being answered. `live` is asked right before the write: false is `dropped`
   * and the plugin is never asked. A run that isn't live, didn't register the channel, or ends mid-call is `stopped`.
   */
  channelReply: ChannelReplyHost["channelReply"];
  /** #1662 §9 step 4: `channel.unbound {bindingRef}`, queued (kept in the store) while the plugin can't take it, sent at its next `ready`. */
  channelUnbound(pluginId: string, bindingId: string): void;
  /** The same, for a ref already made (slice 2's revoke hands its `channel.unbound` here so a stopped plugin gets it at its next start). */
  channelUnboundRef(pluginId: string, bindingRef: string): void;
  /** #1662 §7.3: the one binding a `channel.reply` is running for, else undefined. The fetcher fills only its channel's slots. */
  bindingScope(pluginId: string): { readonly bindingId: string; readonly channelId: string } | undefined;
  /**
   * #1660 §3 [automapal-orcie-be-4]: asks the current run `signin.check {id, personRef, sub}` (3 s). `unsupported` when the run's
   * `initialize` answered an api below 1.1 (it is never called); `unavailable` when no run is live, the entry isn't registered,
   * the call fails or times out, or the answer isn't one the contract names. Never throws.
   */
  signinCheck(o: { pluginId: string; signinId: string; personId: string; sub: string; timeoutMs?: number }): Promise<PluginSigninCheck>;
}

export type PluginSigninCheck =
  | { readonly state: "valid" }
  | { readonly state: "invalid"; readonly reason?: PluginSigninCheckReason }
  | { readonly state: "unsupported" }
  | { readonly state: "unavailable" };

export interface PluginSigninSource { readonly pluginId: string; readonly signinId: string; readonly label: string; readonly state: "ok" | "unavailable" }

/** One live run as the `/plugins/` routes see it (structurally the adapter's MountedPlugin). */
export interface MountedRun {
  readonly id: string;
  readonly enabled: true;
  readonly ports: {
    readonly signin: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly hooks: ReadonlyArray<{ readonly path: string; readonly maxBody?: number }>;
  };
  readonly net: readonly string[];
  readonly people: readonly string[];
  call(method: string, params: unknown): Promise<unknown>;
}

interface Running {
  readonly proc: PluginProcess;
  readonly rpc: PluginRpcPeer;
  readonly channels: Set<string>;
  /** Registered `signin` entries by id, and `hooks` entries by path, from the grant. */
  readonly signin: Map<string, { readonly id: string; readonly label: string }>;
  readonly hooks: Map<string, { readonly path: string; readonly maxBody?: number }>;
  readyTimer?: ReturnType<typeof setTimeout>;
  crashReason?: string;
  ready: boolean;
  /** `ready()` callers waiting on this run. */
  readonly waiters: Array<{ ok: () => void; fail: (e: Error) => void }>;
  /** stderr after its last newline, until the line ends (at most STDERR_LINE_MAX). */
  stderrTail: string;
  /** #1601: the registered `messages` entry ids. */
  readonly messages: Set<string>;
  /** #1601 §4: the registered tool names. */
  readonly tools: Set<string>;
  /** #1662 §2 [automapal-orcie-be-3]: the granted `ports.channels` ids the plugin registered. */
  readonly chatChannels: Set<string>;
  /** #1660 slice 5: the api this run's `initialize` answered; unset for a 1.0 plugin (which answers `{}`). */
  api?: string;
}
interface Slot {
  plugin: InstalledPlugin;
  status: PluginStatus;
  run?: Running;
  restartTimer?: ReturnType<typeof setTimeout>;
  crashes: number[];
  log: string;
  window: { start: number; bytes: number; capped: boolean };
  fetch?: PluginFetcher;
  /** #1601 §3.5: post times for the per-plugin minute and day windows, per thread for its minute, and the audited minute. */
  posts: { minute: number[]; day: number[]; threads: Map<string, number[]>; limited?: { start: number; count: number; entry: string } };
  /** #1601 §4.5: reply times for the per-plugin day and the per-thread 10 minutes. */
  replies: { day: number[]; threads: Map<string, number[]> };
}
interface LinkState { readonly pluginId: string; readonly id: string; readonly sessionKey: string; readonly personId: string; readonly expires: number }

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** plugins-settings-ui.md §6: the page gives these core codes their own text, so a plugin may not borrow them. */
const CORE_LINK_CODES: ReadonlySet<string> = new Set(["state_expired", "state_used", "other_session", "plugin_unavailable"]);
const errCode = (e: unknown) => (e instanceof PluginRpcError ? e.code : "error");

const emptyPosts = (): Slot["posts"] => ({ minute: [], day: [], threads: new Map() });

export function createPluginHost(deps: PluginHostDeps): PluginHost {
  const slots = new Map<string, Slot>();
  const states = new Map<string, LinkState>();
  /** Spent state hashes → when they would have expired, so a second use says `state_used` rather than `state_expired`. */
  const spent = new Map<string, number>();
  const now = () => deps.now().getTime();
  const audit = (kind: string, detail: string) => { try { deps.audit.record({ kind, detail }, deps.now()); } catch { /* the audit never stops the host */ } };

  const notifyEntry = (s: Slot, id: string): PluginNotifyEntry | undefined => s.plugin.grants.ports.notify?.find((e) => e.id === id);
  const slotOf = (id: string) => { const s = slots.get(id); if (!s) throw new PluginRpcError("no_plugin"); return s; };
  /** A full channel id → its running slot and notify entry, or undefined. */
  const channelOf = (full: string) => {
    const at = full.indexOf("--");
    if (at < 0) return undefined;
    const s = slots.get(full.slice(0, at));
    const entry = s && notifyEntry(s, full.slice(at + 2));
    return s && entry ? { s, entry } : undefined;
  };

  /** #1601 §4.3: an agent as the plugin sees it, stable per install, never the agent id. */
  const agentRef = (pluginId: string, agentId: string): string => {
    const key = deps.serverKey.load(true);
    if (!key) throw new Error("no server key");
    const sub = createHmac("sha256", key).update(AGENT_REF_PURPOSE).digest();
    return createHmac("sha256", sub).update(`${pluginId}\n${deps.store.installId(pluginId)}\n${agentId}`).digest("base64url");
  };
  const bindingRef = (pluginId: string, bindingId: string): string => {
    const key = deps.serverKey.load(true);
    if (!key) throw new Error("no server key");
    const sub = createHmac("sha256", key).update(BINDING_REF_PURPOSE).digest();
    return createHmac("sha256", sub).update(`${pluginId}\n${deps.store.installId(pluginId)}\n${bindingId}`).digest("base64url");
  };
  /** #1662 §7: the reply line per plugin, and the binding in scope while one runs. */
  const replyLine = new Map<string, Promise<unknown>>();
  const scopes = new Map<string, { readonly bindingId: string; readonly channelId: string }>();
  const personRef = (pluginId: string, personId: string): string => {
    const key = deps.serverKey.load(true);
    if (!key) throw new Error("no server key");
    const sub = createHmac("sha256", key).update(PERSON_REF_PURPOSE).digest();
    return createHmac("sha256", sub).update(`${pluginId}\n${deps.store.installId(pluginId)}\n${personId}`).digest("base64url");
  };

  /** One plugin record (a `log` call or one stderr line): escaped, prefixed by the host, then counted against the 64 KB. */
  const appendRecord = (s: Slot, prefix: string, text: string) => appendLog(s, `${prefix} ${escapeLogText(text)}\n`);
  const appendStderr = (s: Slot, r: Running, chunk: string, flush = false) => {
    const parts = (r.stderrTail + chunk).split("\n");
    let tail = parts.pop()!;
    const line = (l: string) => { let i = 0; do appendRecord(s, "[stderr]", l.slice(i, i + STDERR_LINE_MAX)); while ((i += STDERR_LINE_MAX) < l.length); };
    for (const l of parts) line(l.endsWith("\r") ? l.slice(0, -1) : l);
    while (tail.length > STDERR_LINE_MAX) { line(tail.slice(0, STDERR_LINE_MAX)); tail = tail.slice(STDERR_LINE_MAX); }
    if (flush && tail) { line(tail); tail = ""; }
    r.stderrTail = tail;
  };
  const appendLog = (s: Slot, text: string) => {
    const t = now();
    if (t - s.window.start >= 60_000) s.window = { start: t, bytes: 0, capped: false };
    const room = PLUGIN_STDERR.bytesPerMinute - s.window.bytes;
    if (room <= 0) {
      if (!s.window.capped) { s.window.capped = true; s.log += "[orcie: stderr over 64 KB this minute, dropped until the next]\n"; }
      return;
    }
    const buf = Buffer.from(text);
    // A record cut at the budget still ends its line, so the host's marker after it starts a line of its own.
    const kept = buf.length > room ? `${buf.subarray(0, Math.max(room - 1, 0)).toString()}\n` : text;
    s.window.bytes += Math.min(buf.length, room);
    s.log += kept;
    if (s.log.length > PLUGIN_STDERR.keepBytes) {
      const cut = s.log.slice(s.log.length - PLUGIN_STDERR.keepBytes);
      s.log = cut.slice(cut.indexOf("\n") + 1); // drop the partial first line too
    }
  };

  const dropChannels = (r: Running) => { for (const id of r.channels) deps.notifier.unregister(id); r.channels.clear(); };
  const settle = (r: Running, e?: Error) => { for (const w of r.waiters.splice(0)) if (e) w.fail(e); else w.ok(); };

  const sendForget = async (s: Slot, ref: string, queued: boolean): Promise<void> => {
    const id = s.plugin.pluginId;
    const rpc = s.run?.rpc;
    if (!rpc || rpc.closed) { deps.store.queueForget(id, ref); if (!queued) audit("plugin.forget", `${id} queued`); return; }
    try {
      await rpc.call("person.forget", { personRef: ref });
      deps.store.unqueueForget(id, ref);
      audit("plugin.forget", `${id} ok`);
    } catch (e) {
      const code = errCode(e);
      deps.store.queueForget(id, ref);
      audit("plugin.forget", code === "timeout" || code === "closed" ? `${id} queued` : `${id} failed ${code}`);
    }
  };

  /** #1662 §9 step 4, like sendForget: kept in the store until the plugin answers. A store without the queue keeps nothing. */
  const sendUnbound = async (s: Slot, ref: string, queued: boolean): Promise<void> => {
    const id = s.plugin.pluginId;
    const r = s.run;
    const keep = () => deps.store.queueUnbound?.(id, ref);
    if (!r || r.rpc.closed || (!queued && !r.ready)) { keep(); if (!queued) audit("channel.unbound", `${id} queued`); return; }
    try {
      await r.rpc.call("channel.unbound", { bindingRef: ref });
      deps.store.unqueueUnbound?.(id, ref);
      audit("channel.unbound", `${id} ok`);
    } catch (e) {
      const code = errCode(e);
      keep();
      audit("channel.unbound", code === "timeout" || code === "closed" ? `${id} queued` : `${id} failed ${code}`);
    }
  };

  const threadRef = (pluginId: string, conversationId: string, seq: number): string => {
    const key = deps.serverKey.load(true);
    if (!key) throw new Error("no server key");
    const sub = createHmac("sha256", key).update(THREAD_REF_PURPOSE).digest();
    return createHmac("sha256", sub).update(`${pluginId}\n${deps.store.installId(pluginId)}\n${conversationId}\n${seq}`).digest("base64url");
  };
  const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

  /** §3.5: the windows, pruned to now; undefined if a post may go, else how long until it may. */
  const overLimit = (s: Slot, thread: string, t: number): number | undefined => {
    const w = s.posts;
    w.minute = w.minute.filter((x) => t - x < 60_000);
    w.day = w.day.filter((x) => t - x < 86_400_000);
    for (const [k, v] of w.threads) { const kept = v.filter((x) => t - x < 60_000); if (kept.length) w.threads.set(k, kept); else w.threads.delete(k); }
    const th = w.threads.get(thread) ?? [];
    const waits: number[] = [];
    if (w.minute.length >= PLUGIN_AGENT_LIMITS.postsPerMinute) waits.push(w.minute[w.minute.length - PLUGIN_AGENT_LIMITS.postsPerMinute]! + 60_000 - t);
    if (th.length >= PLUGIN_AGENT_LIMITS.postsPerThreadMinute) waits.push(th[th.length - PLUGIN_AGENT_LIMITS.postsPerThreadMinute]! + 60_000 - t);
    if (w.day.length >= PLUGIN_AGENT_LIMITS.postsPerDay) waits.push(w.day[w.day.length - PLUGIN_AGENT_LIMITS.postsPerDay]! + 86_400_000 - t);
    return waits.length ? Math.max(1, ...waits) : undefined;
  };
  /** §3.5/§6: a closed minute with more refusals than the first is audited with its count, on the plugin's next call. */
  const flushLimited = (s: Slot, t: number) => {
    const l = s.posts.limited;
    if (!l || t - l.start < 60_000) return;
    if (l.count > 1) audit("plugin.message.limited", `${s.plugin.pluginId} ${l.entry} ${l.count}`);
    s.posts.limited = undefined;
  };
  /** The first refusal in each minute is audited at once, so a looping plugin writes at most two lines a minute. */
  const auditLimited = (s: Slot, entry: string, t: number) => {
    flushLimited(s, t);
    const l = s.posts.limited;
    if (l) { l.count++; return; }
    s.posts.limited = { start: t, count: 1, entry };
    audit("plugin.message.limited", `${s.plugin.pluginId} ${entry} 1`);
  };

  /** §3.2–§3.5. Every refusal is audited by code; never the text, a personRef or a threadRef. */
  const postMessage = (s: Slot, r: Running, p: Record<string, unknown>): { thread: string; seq: number } => {
    const id = s.plugin.pluginId;
    const m = deps.messages;
    if (!m) throw new PluginRpcError("not_implemented");
    const entry = s.plugin.grants.ports.messages?.find((e) => e.id === p.entry);
    // An ungranted entry is named "?" in the audit: the plugin's own string never reaches it.
    const refuse = (code: string, data?: Record<string, number>): never => {
      if (code !== "rate_limited") audit("plugin.message", `${id} ${entry?.id ?? "?"} refused ${code}`);
      throw new PluginRpcError(code, data);
    };
    const t = now();
    flushLimited(s, t);
    if (typeof p.text !== "string" || p.text.trim() === "") throw new PluginRpcError("bad_params");
    if (p.as !== undefined && typeof p.as !== "string") throw new PluginRpcError("bad_params");
    if (p.thread !== undefined && typeof p.thread !== "string") throw new PluginRpcError("bad_params");
    if (p.key !== undefined && (typeof p.key !== "string" || p.key === "" || [...p.key].length > PLUGIN_AGENT_LIMITS.postKeyChars)) throw new PluginRpcError("bad_key");
    if (!entry || !r.messages.has(entry.id) || s.status !== "running") return refuse("not_granted");
    const target = deps.store.getTarget(id, entry.id);
    if (!target || !m.canPost(target.conversationId)) return refuse("no_target");
    const text = p.text;
    const bad = text.length > PLUGIN_AGENT_LIMITS.postTextChars ? "too_long" : m.checkText(text);
    if (bad) return refuse(bad);
    const key = p.key as string | undefined;
    if (key !== undefined) {
      const first = deps.store.keyGet(id, key, t, PLUGIN_AGENT_LIMITS.postKeyTtlMs);
      if (first !== undefined) { audit("plugin.message", `${id} ${entry.id} duplicate`); return JSON.parse(first) as { thread: string; seq: number }; }
    }
    // §3.3: who it is from.
    let personId: string | undefined;
    const as = p.as ?? "self";
    if (as !== "self") {
      if (!entry.as.includes("member") || !target.asMember || !s.plugin.grants.people.includes("link")) return refuse("not_granted");
      if (!deps.store.hasAnyLink(id, as as string)) return refuse("not_linked");
      personId = m.personIds().find((pid) => safeEq(personRef(id, pid), as as string));
      if (!personId) return refuse("not_linked");
      if (!m.canPost(target.conversationId, personId)) return refuse("not_member");
    }
    // §3.1: where in the target.
    // A threadRef is `<seq>.<HMAC(install, conversation, seq)>`: checked against the target, then the thread itself.
    let parentSeq = target.parentSeq;
    if (p.thread !== undefined) {
      const ref = p.thread as string;
      const seq = Number(ref.slice(0, Math.max(ref.indexOf("."), 0)));
      const ok = Number.isSafeInteger(seq) && seq > 0 && safeEq(ref, `${seq}.${threadRef(id, target.conversationId, seq)}`)
        && (target.parentSeq !== undefined ? seq === target.parentSeq : deps.store.hasThread(id, target.conversationId, seq));
      if (!ok) return refuse("bad_thread");
      parentSeq = seq;
    }
    const wait = overLimit(s, `${target.conversationId}\n${parentSeq ?? "new"}`, t);
    if (wait !== undefined) { auditLimited(s, entry.id, t); return refuse("rate_limited", { retryAfterMs: wait }); }
    const name = pluginSenderName(s.plugin.name ?? id) || id;
    const selfId = `plugin:${id}:${deps.store.installId(id).slice(0, 8)}`;
    const seq = m.post({
      conversationId: target.conversationId, ...(parentSeq !== undefined ? { parentSeq } : {}), text,
      senderId: personId ?? selfId, senderName: name, viaPlugin: id, viaPluginName: name, ...(personId ? { personId } : {}),
    });
    s.posts.minute.push(t);
    s.posts.day.push(t);
    const top = parentSeq ?? seq;
    const tk = `${target.conversationId}\n${top}`;
    s.posts.threads.set(tk, [...(s.posts.threads.get(tk) ?? []), t]);
    if (parentSeq === undefined) deps.store.addThread(id, target.conversationId, seq);
    const answer = { thread: `${top}.${threadRef(id, target.conversationId, top)}`, seq };
    audit("plugin.message", `${id} ${entry.id} ${target.conversationId} ok as ${personId ?? "self"}`);
    if (key !== undefined) deps.store.keyPut(id, key, JSON.stringify(answer), t, PLUGIN_AGENT_LIMITS.postKeyTtlMs, PLUGIN_AGENT_LIMITS.postKeys);
    return answer;
  };

  const onCall = (s: Slot, r: Running) => async (method: string, params: unknown): Promise<unknown> => {
    const p = (typeof params === "object" && params !== null && !Array.isArray(params) ? params : {}) as Record<string, unknown>;
    switch (method) {
      case "register": {
        if (r.ready) throw new PluginRpcError("after_ready");
        if (p.port === "signin") {
          const e = typeof p.id === "string" ? s.plugin.grants.ports.signin?.find((x) => x.id === p.id) : undefined;
          if (!e) throw new PluginRpcError("not_granted");
          r.signin.set(e.id, { id: e.id, label: e.label });
          return { ok: true };
        }
        if (p.port === "hooks") {
          const e = typeof p.path === "string" ? s.plugin.grants.ports.hooks?.find((x) => x.path === p.path) : undefined;
          if (!e) throw new PluginRpcError("not_granted");
          r.hooks.set(e.path, e.maxBody === undefined ? { path: e.path } : { path: e.path, maxBody: e.maxBody });
          return { ok: true };
        }
        if (p.port === "messages") {
          const e = typeof p.id === "string" ? s.plugin.grants.ports.messages?.find((x) => x.id === p.id) : undefined;
          if (!e) throw new PluginRpcError("not_granted");
          r.messages.add(e.id);
          return { ok: true };
        }
        if (p.port === "tools") {
          const t = typeof p.name === "string" ? s.plugin.tools?.find((x) => x.name === p.name) : undefined;
          if (!t) throw new PluginRpcError("not_granted");
          r.tools.add(t.name);
          return { ok: true };
        }
        if (p.port === "channels") {
          const e = typeof p.id === "string" ? s.plugin.grants.ports.channels?.find((x) => x.id === p.id) : undefined;
          if (!e) throw new PluginRpcError("not_granted");
          r.chatChannels.add(e.id);
          return { ok: true };
        }
        if (p.port !== "notify") throw new PluginRpcError("bad_port");
        if (typeof p.id !== "string" || !notifyEntry(s, p.id)) throw new PluginRpcError("not_granted");
        const id = p.id;
        let ch;
        try {
          ch = buildPluginChannel(s.plugin.pluginId, params, async (to, n: MemberNotification) => {
            const live = s.run;
            if (!live || !live.ready || live.rpc.closed) throw new Error("plugin not running");
            const notice = n.link === undefined ? { title: n.title, text: n.text } : { title: n.title, text: n.text, link: n.link };
            await live.rpc.call("notify.send", { id, personRef: personRef(s.plugin.pluginId, to.personId), notice });
          });
          deps.notifier.register(ch);
        } catch { throw new PluginRpcError("bad_register"); }
        r.channels.add(ch.id);
        return { ok: true };
      }
      case "ready": {
        if (r.ready) return { ok: true };
        if (r.readyTimer) clearTimeout(r.readyTimer);
        // §4: the queued forgets go after `register` and before the host accepts `ready`.
        await Promise.all(deps.store.queuedForgets(s.plugin.pluginId).map((ref) => sendForget(s, ref, true)));
        // #1662 §9 step 4: so are the unbounds queued while it was stopped, so no revoked group is acknowledged again.
        await Promise.all((deps.store.queuedUnbounds?.(s.plugin.pluginId) ?? []).map((ref) => sendUnbound(s, ref, true)));
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        r.ready = true;
        s.status = "running";
        audit("plugin.started", s.plugin.pluginId);
        settle(r);
        return { ok: true };
      }
      case "log": {
        const level = ["debug", "info", "warn", "error"].includes(p.level as string) ? (p.level as string) : "info";
        appendRecord(s, `[${level}]`, typeof p.text === "string" ? p.text : "");
        return { ok: true };
      }
      case "fetch": {
        // [automapal-orcie-be-4] Every call is checked again inside the fetcher (§5); only a live run of this plugin can make one.
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        const f = s.fetch ?? (s.fetch = deps.fetcher?.(s.plugin));
        if (!f) throw new PluginRpcError("not_implemented");
        return f(params);
      }
      case "oauth.token": {
        // #1795 §14.3 [automapal-orcie-be-4]: a binding's key slot only while this plugin works for that binding (the fetch scope).
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        if (!deps.oauth) throw new PluginRpcError("not_implemented");
        return deps.oauth.token(s.plugin.pluginId, params, scopes.get(s.plugin.pluginId));
      }
      case "cloud.call": {
        // Q150c (#2038 §6.1) [automapal-orcie-fe-3]: only for the binding this plugin works for right now, and only a shared-mode one.
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        if (!deps.cloudCall) throw new PluginRpcError("not_implemented");
        return deps.cloudCall(s.plugin.pluginId, params, scopes.get(s.plugin.pluginId));
      }
      case "kv.get": case "kv.put": case "kv.delete": {
        // [automapal-orcie-be-4] §4: one store per plugin, 1 MB in total (keys and values, UTF-8), wiped by remove (§7).
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        const key = p.key;
        if (typeof key !== "string" || key === "" || Buffer.byteLength(key, "utf8") > PLUGIN_KV.keyBytes) throw new PluginRpcError("bad_key");
        const id = s.plugin.pluginId;
        if (method === "kv.get") return { value: deps.store.kvGet(id, key) ?? null };
        if (method === "kv.delete") { deps.store.kvDelete(id, key); return { ok: true }; }
        if (typeof p.value !== "string") throw new PluginRpcError("bad_value");
        if (!deps.store.kvPut(id, key, p.value, PLUGIN_LIMITS.kvBytes)) throw new PluginRpcError("kv_full");
        return { ok: true };
      }
      case "messages.post": {
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        return postMessage(s, r, p);
      }
      case "channel.pair": case "channel.deliver": case "hook.verify": {
        if (s.run !== r || r.rpc.closed) throw new PluginRpcError("closed");
        if (!deps.channels) throw new PluginRpcError("not_implemented");
        const pid = s.plugin.pluginId;
        return deps.channels.call({
          pluginId: pid, installId: deps.store.installId(pid), grants: s.plugin.grants, ...(s.plugin.name !== undefined ? { name: s.plugin.name } : {}),
          registered: r.chatChannels, running: s.status === "running", threadRef: (cid, seq) => threadRef(pid, cid, seq),
          keySlots: (s.plugin.secretSlots ?? []).filter((x) => x.key === true).map((x) => x.name),
        }, method, p);
      }
      default:
        throw new PluginRpcError("unknown_method");
    }
  };

  const scheduleRestart = (s: Slot) => {
    const t = now();
    s.crashes = s.crashes.filter((c) => t - c < PLUGIN_RESTART.failWindowMs);
    if (s.crashes.length >= PLUGIN_RESTART.failCrashes) {
      s.status = "failing";
      audit("plugin.failing", s.plugin.pluginId);
      return;
    }
    s.status = "stopped";
    const delay = Math.min(PLUGIN_RESTART.firstMs * 2 ** (s.crashes.length - 1), PLUGIN_RESTART.maxMs);
    s.restartTimer = setTimeout(() => { s.restartTimer = undefined; if (s.status === "stopped") start(s.plugin.pluginId); }, delay);
  };

  const start = (pluginId: string) => {
    const s = slotOf(pluginId);
    if (s.run) return;
    if (s.restartTimer) { clearTimeout(s.restartTimer); s.restartTimer = undefined; }
    s.status = "starting";
    const proc = deps.processes({ pluginId, packageDir: s.plugin.packageDir, entry: s.plugin.entry });
    // eslint-disable-next-line prefer-const
    let r: Running;
    const rpc = createPluginRpc({
      write: (line) => proc.write(line),
      onCall: (m, params) => onCall(s, r)(m, params),
      onProtocolError: (code) => { r.crashReason = code; proc.kill(); },
    });
    r = { proc, rpc, channels: new Set(), signin: new Map(), hooks: new Map(), ready: false, waiters: [], stderrTail: "", messages: new Set(), tools: new Set(), chatChannels: new Set() };
    s.run = r;
    proc.onStdout((c) => rpc.feed(c));
    proc.onStderr((c) => appendStderr(s, r, c));
    proc.onExit((code) => {
      appendStderr(s, r, "", true);
      if (s.run !== r) return;
      if (r.readyTimer) clearTimeout(r.readyTimer);
      rpc.close();
      dropChannels(r);
      s.run = undefined;
      const reason = r.crashReason ?? (code === null ? "signal" : String(code));
      settle(r, new Error(`plugin ${pluginId} exited before ready: ${reason}`));
      if (s.status === "disabled") return;
      audit("plugin.crashed", `${pluginId} ${reason}`);
      s.crashes.push(now());
      scheduleRestart(s);
    });
    r.readyTimer = setTimeout(() => { if (!r.ready) { r.crashReason = "ready_timeout"; proc.kill(); } }, PLUGIN_LIMITS.readyTimeoutMs);
    rpc.call("initialize", { api: PLUGIN_API_VERSION, pluginId, grants: s.plugin.grants })
      .then((res) => { const api = res !== null && typeof res === "object" ? (res as { api?: unknown }).api : undefined; if (typeof api === "string") r.api = api; })
      .catch((e) => { if (!rpc.closed) { r.crashReason = `initialize_${errCode(e)}`; proc.kill(); } });
  };

  const stop = (s: Slot, status: PluginStatus) => {
    s.status = status;
    if (s.restartTimer) { clearTimeout(s.restartTimer); s.restartTimer = undefined; }
    const r = s.run;
    if (!r) return;
    s.run = undefined;
    if (r.readyTimer) clearTimeout(r.readyTimer);
    r.rpc.close();
    dropChannels(r);
    settle(r, new Error(`plugin ${s.plugin.pluginId} stopped before ready`));
    r.proc.kill();
  };

  const linkTarget = (channelId: string) => {
    const c = channelOf(channelId);
    if (!c || c.entry.link !== true || !c.s.run?.ready) return undefined;
    return c;
  };
  const prune = () => {
    const t = now();
    for (const [k, v] of states) if (v.expires <= t) states.delete(k);
    while (states.size >= LINK_STATE.max) states.delete(states.keys().next().value as string);
    for (const [k, v] of spent) if (v <= t) spent.delete(k);
    while (spent.size >= LINK_STATE.max) spent.delete(spent.keys().next().value as string);
  };
  /** A plugin's first `link: true` notify entry, as a full channel id, for a callback whose state names none. */
  const firstLinkChannel = (pluginId: string): string => {
    const e = slots.get(pluginId)?.plugin.grants.ports.notify?.find((n) => n.link === true);
    try { return e ? pluginChannelId(pluginId, e.id) : pluginId; } catch { return pluginId; }
  };
  /** §4: the plugin's link URL is `https`, port 443, no userinfo, and its host one of the granted `net` hosts. */
  const linkUrlOk = (url: unknown, grants: PluginGrants): url is string => {
    const host = httpsHost(url);
    if (!host || new URL(url as string).port !== "") return false;
    return grants.net.some((h) => h.toLowerCase() === host);
  };

  const add = (p: InstalledPlugin, enabled = true) => {
    if (slots.has(p.pluginId)) throw new Error(`plugin ${p.pluginId} is already added`);
    pluginChannelId(p.pluginId, "x"); // the id rule (§2)
    slots.set(p.pluginId, { plugin: p, status: enabled ? "stopped" : "disabled", crashes: [], log: "", window: { start: now(), bytes: 0, capped: false }, posts: emptyPosts(), replies: { day: [], threads: new Map() } });
    if (enabled) start(p.pluginId);
  };

  return {
    add,
    set(p) {
      const s = slots.get(p.pluginId);
      if (!s) { add(p, false); return; }
      stop(s, "disabled");
      s.plugin = p;
      s.crashes = [];
    },
    start(pluginId) { const s = slotOf(pluginId); s.crashes = []; start(pluginId); },
    ready(pluginId) {
      const r = slots.get(pluginId)?.run;
      if (!r) return Promise.reject(new Error(`plugin ${pluginId} is not running`));
      if (r.ready) return Promise.resolve();
      return new Promise((ok, fail) => { r.waiters.push({ ok, fail }); });
    },
    disable(pluginId) { stop(slotOf(pluginId), "disabled"); deps.oauth?.drop(pluginId); },
    remove(pluginId) {
      const s = slotOf(pluginId);
      // #1662: before the stop, so `channel.unbound` may still reach the run.
      try { deps.channels?.removePlugin(pluginId); } catch { /* the rows go with the install below or on the next remove */ }
      stop(s, "disabled");
      for (const e of s.plugin.grants.ports.notify ?? []) {
        try { deps.prefs.forgetChannel(pluginChannelId(pluginId, e.id)); } catch { /* not a valid id, so never registered */ }
      }
      for (const [k, v] of states) if (v.pluginId === pluginId) states.delete(k);
      deps.store.dropLinks(pluginId);
      deps.store.dropKv(pluginId);
      deps.store.dropTargets(pluginId);
      deps.store.dropThreads(pluginId);
      deps.store.dropKeys(pluginId);
      deps.store.dropQueue(pluginId);
      deps.store.dropInstall(pluginId);
      scopes.delete(pluginId);
      deps.oauth?.drop(pluginId);
      replyLine.delete(pluginId);
      slots.delete(pluginId);
    },
    stopAll() { for (const s of slots.values()) stop(s, "disabled"); },
    status: (pluginId) => slots.get(pluginId)?.status,
    personRef,
    async forgetPerson(personId) {
      await Promise.all([...slots.values()].map(async (s) => {
        try {
          const ref = personRef(s.plugin.pluginId, personId);
          deps.store.dropRefLinks(s.plugin.pluginId, ref);
          await sendForget(s, ref, false);
        } catch { audit("plugin.forget", `${s.plugin.pluginId} failed error`); }
      }));
    },
    linkable: (channelId) => linkTarget(channelId) !== undefined,
    async linkBegin({ channelId, sessionKey, personId }) {
      const c = linkTarget(channelId);
      if (!c) throw new PluginRpcError("not_linkable");
      prune();
      const state = randomBytes(32).toString("base64url");
      const key = sha256(state);
      states.set(key, { pluginId: c.s.plugin.pluginId, id: c.entry.id, sessionKey, personId, expires: now() + LINK_STATE.ttlMs });
      try {
        const res = (await c.s.run!.rpc.call("link.begin", { id: c.entry.id, state, redirect: `/plugins/${c.s.plugin.pluginId}/link/callback` })) as { url?: unknown } | null;
        if (!linkUrlOk(res?.url, c.s.plugin.grants)) throw new PluginRpcError("bad_url");
        return { url: res!.url as string };
      } catch (e) {
        states.delete(key);
        audit("plugin.link", `${c.s.plugin.pluginId} refused ${errCode(e)}`);
        throw e instanceof PluginRpcError ? e : new PluginRpcError("error");
      }
    },
    async linkComplete({ pluginId, sessionKey, personId, query }) {
      let channelId = firstLinkChannel(pluginId);
      const refuse = (code: string) => {
        audit("plugin.link", `${slots.has(pluginId) ? pluginId : "unknown"} refused ${code}`);
        return { channelId, ok: false as const, code };
      };
      prune();
      const state = new URLSearchParams(query).get("state");
      if (!state) return refuse("state_expired");
      const key = sha256(state);
      const st = states.get(key);
      if (!st) return refuse(spent.has(key) ? "state_used" : "state_expired");
      // Any use spends it: a state seen by another session or plugin is never good again.
      states.delete(key);
      spent.set(key, st.expires);
      if (st.pluginId === pluginId) channelId = pluginChannelId(pluginId, st.id);
      if (st.expires <= now()) return refuse("state_expired");
      if (st.pluginId !== pluginId || st.sessionKey !== sessionKey || st.personId !== personId) return refuse("other_session");
      const s = slots.get(pluginId);
      const rpc = s?.run?.ready ? s.run.rpc : undefined;
      if (!s || !rpc) return refuse("plugin_unavailable");
      const ref = personRef(pluginId, st.personId);
      try {
        await rpc.call("link.complete", { id: st.id, personRef: ref, query });
      } catch (e) {
        const code = errCode(e);
        return refuse(/^[a-z0-9_]{1,32}$/.test(code) && !CORE_LINK_CODES.has(code) ? code : "plugin_error");
      }
      deps.store.setLink(pluginId, st.id, ref);
      audit("plugin.link", `${pluginId} ok`);
      return { channelId, ok: true };
    },
    linkInfo(channelId, personId) {
      const c = channelOf(channelId);
      if (!c || c.entry.link !== true) return undefined;
      try { return { linked: deps.store.hasLink(c.s.plugin.pluginId, c.entry.id, personRef(c.s.plugin.pluginId, personId)) }; } catch { return { linked: false }; }
    },
    async linkForget({ channelId, personId }) {
      const c = linkTarget(channelId);
      if (!c) throw new PluginRpcError("not_linkable");
      const ref = personRef(c.s.plugin.pluginId, personId);
      await c.s.run!.rpc.call("link.forget", { id: c.entry.id, personRef: ref });
      deps.store.dropLink(c.s.plugin.pluginId, c.entry.id, ref);
    },
    stderrLog: (pluginId) => slots.get(pluginId)?.log ?? "",
    signinSources() {
      const out: PluginSigninSource[] = [];
      for (const s of slots.values()) {
        if (s.status === "disabled") continue;
        const r = s.run, live = !!r && r.ready && !r.rpc.closed && s.status === "running";
        for (const e of s.plugin.grants.ports.signin ?? []) out.push({ pluginId: s.plugin.pluginId, signinId: e.id, label: e.label, state: live && r!.signin.has(e.id) ? "ok" : "unavailable" });
      }
      return out;
    },
    async callTool(pluginId, name, input, ctx) {
      const s = slots.get(pluginId);
      const r = s?.run;
      if (!s || !r || !r.ready || r.rpc.closed || s.status !== "running" || !r.tools.has(name)) throw new PluginRpcError("stopped");
      // §4.3: `thread` only for a thread this install started, or its target's own thread.
      let thread: string | undefined;
      const { conversationId: cid, threadSeq: seq } = ctx;
      if (cid !== undefined && seq !== undefined) {
        const ours = deps.store.hasThread(pluginId, cid, seq)
          || (s.plugin.grants.ports.messages ?? []).some((e) => { const t = deps.store.getTarget(pluginId, e.id); return t?.conversationId === cid && t.parentSeq === seq; });
        if (ours) thread = `${seq}.${threadRef(pluginId, cid, seq)}`;
      }
      if (ctx.reply) {
        if (!thread) throw new PluginRpcError("not_origin");
        const t = now(), w = s.replies;
        w.day = w.day.filter((x) => t - x < 86_400_000);
        const tk = `${cid}\n${seq}`;
        const th = (w.threads.get(tk) ?? []).filter((x) => t - x < PLUGIN_AGENT_LIMITS.replyWindowMs);
        w.threads.set(tk, th);
        if (th.length >= PLUGIN_AGENT_LIMITS.repliesPerThread || w.day.length >= PLUGIN_AGENT_LIMITS.repliesPerDay) throw new PluginRpcError("reply_limited");
        th.push(t);
        w.day.push(t);
      }
      const call = {
        agent: agentRef(pluginId, ctx.agentId),
        ...(ctx.personId !== undefined ? { person: personRef(pluginId, ctx.personId) } : {}),
        ...(thread !== undefined ? { thread } : {}),
      };
      try {
        return await r.rpc.call("tool.call", { name, input, call }, PLUGIN_AGENT_LIMITS.toolTimeoutMs);
      } catch (e) {
        // The run ended or restarted mid-call: `stopped`, like one that wasn't live (§5).
        throw e instanceof PluginRpcError && e.code !== "closed" && s.run === r && !r.rpc.closed ? e : new PluginRpcError("stopped");
      }
    },
    bindingRef,
    bindingScope: (pluginId) => scopes.get(pluginId),
    channelUnbound(pluginId, bindingId) {
      const s = slots.get(pluginId);
      if (!s) return;
      let ref: string;
      try { ref = bindingRef(pluginId, bindingId); } catch { return; }
      void sendUnbound(s, ref, false);
    },
    channelUnboundRef(pluginId, ref) {
      const s = slots.get(pluginId);
      if (s && typeof ref === "string" && ref) void sendUnbound(s, ref, false);
    },
    channelReply(pluginId, req: ChannelReplyRequest, live) {
      const run = async (): Promise<ChannelReplyResult> => {
        const s = slots.get(pluginId);
        const r = s?.run;
        if (!live()) return "dropped";
        if (!s || !r || !r.ready || r.rpc.closed || s.status !== "running" || !r.chatChannels.has(req.channelId)) return { code: "stopped" };
        const params = {
          bindingRef: bindingRef(pluginId, req.bindingId), group: req.group, replyTo: req.replyTo,
          threadRef: `${req.threadSeq}.${threadRef(pluginId, req.conversationId, req.threadSeq)}`, text: req.text, key: req.key,
          ...(req.files && req.files.length > 0 ? { files: req.files.map((f) => ({ fileRef: f.fileRef, name: f.name, size: f.size, contentType: f.contentType })) } : {}),
          ...(deps.isSharedScope?.(pluginId, { bindingId: req.bindingId, channelId: req.channelId }) ? { mode: "cloud" as const } : {}),
        };
        // Revoke wins: asked again right before the write, after everything above.
        if (!live()) return "dropped";
        scopes.set(pluginId, { bindingId: req.bindingId, channelId: req.channelId });
        try {
          // #1794 §6.2 [automapal-orcie-be]: with files the plugin uploads them in this call, each with up to 60 s.
          const files = params.files?.length ?? 0;
          const res = await r.rpc.call("channel.reply", params, files > 0 ? PLUGIN_AGENT_LIMITS.toolTimeoutMs + files * PLUGIN_CHANNEL_FILE_LIMITS.transferTimeoutMs : PLUGIN_AGENT_LIMITS.toolTimeoutMs);
          if (files === 0) return "ok";
          const list = res !== null && typeof res === "object" && Array.isArray((res as { files?: unknown }).files) ? (res as { files: unknown[] }).files : [];
          return { ok: true, files: Array.from({ length: files }, (_v, i) => {
            const x = list[i] as { ok?: unknown; error?: unknown } | undefined;
            return x && typeof x === "object" && x.ok === true ? { ok: true as const } : { error: x && typeof x === "object" && typeof x.error === "string" ? x.error : "internal" };
          }) };
        } catch (e) {
          if (!(e instanceof PluginRpcError) || e.code === "closed" || s.run !== r || r.rpc.closed) return { code: "stopped" };
          return { code: e.code };
        } finally {
          if (scopes.get(pluginId)?.bindingId === req.bindingId) scopes.delete(pluginId);
        }
      };
      const prev = replyLine.get(pluginId) ?? Promise.resolve();
      const next = prev.then(run, run);
      const tail = next.catch(() => undefined);
      replyLine.set(pluginId, tail);
      void tail.then(() => { if (replyLine.get(pluginId) === tail) replyLine.delete(pluginId); });
      return next;
    },
    async signinCheck({ pluginId, signinId, personId, sub, timeoutMs = PLUGIN_SIGNIN_CHECK_TIMEOUT_MS }) {
      const s = slots.get(pluginId);
      const r = s?.run;
      if (!s || !r || !r.ready || r.rpc.closed || s.status !== "running" || !r.signin.has(signinId)) return { state: "unavailable" };
      if (!pluginApiHasSigninCheck(r.api)) return { state: "unsupported" };
      let res: unknown;
      try {
        res = await r.rpc.call("signin.check", { id: signinId, personRef: personRef(pluginId, personId), sub }, timeoutMs);
      } catch {
        return { state: "unavailable" };
      }
      if (res === null || typeof res !== "object") return { state: "unavailable" };
      const { valid, reason } = res as { valid?: unknown; reason?: unknown };
      if (valid === true) return { state: "valid" };
      if (valid !== false) return { state: "unavailable" };
      return (PLUGIN_SIGNIN_CHECK_REASONS as readonly unknown[]).includes(reason) ? { state: "invalid", reason: reason as PluginSigninCheckReason } : { state: "invalid" };
    },
    mounted() {
      const out: MountedRun[] = [];
      for (const s of slots.values()) {
        const r = s.run;
        if (!r || !r.ready || r.rpc.closed || s.status !== "running") continue;
        const g = s.plugin.grants;
        out.push({
          id: s.plugin.pluginId, enabled: true, net: g.net, people: g.people,
          ports: { signin: [...r.signin.values()], hooks: [...r.hooks.values()] },
          call: (method, params) => (s.run !== r || r.rpc.closed ? Promise.reject(new PluginRpcError("closed")) : r.rpc.call(method, params)),
        });
      }
      return out;
    },
    callPlugin(pluginId, method, params) {
      const s = slots.get(pluginId);
      const r = s?.run;
      if (!s || !r || r.rpc.closed || s.status !== "running") return Promise.reject(new PluginRpcError("closed"));
      return r.rpc.call(method, params);
    },
  };
}
