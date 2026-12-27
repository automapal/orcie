// #1440 slice 2 [automapal-orcie-be]: the plugin supervisor (docs/design/plugin-host.md §3, §4, §7). It starts each enabled plugin
// through a PluginProcessFactory, speaks JSON-RPC to it, registers its notify channels with the notifier, restarts it with backoff,
// caps its stderr, computes personRefs, sends `person.forget` (queued when the plugin can't take it), and owns the session-bound
// "Link my account" state. A plugin never sees a person id, a session or a cookie.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { PLUGIN_API_VERSION, PLUGIN_LIMITS, type PluginGrants, type PluginNotifyEntry } from "@orcie/contract";
import type { AuditLog, MemberNotification, NotificationPrefs, PluginProcess, PluginProcessFactory, PluginStore } from "../ports.js";
import type { Notifier } from "./notifications.js";
import { buildPluginChannel, pluginChannelId } from "./plugin-channel.js";
import { createPluginRpc, PluginRpcError, type PluginRpcPeer } from "./plugin-rpc.js";
import { httpsHost } from "./vault-egress.js";

/** One installed plugin as the supervisor needs it: the owner's grants, never the manifest's wishes alone. */
export interface InstalledPlugin {
  readonly pluginId: string;
  readonly packageDir: string;
  readonly entry: string;
  readonly grants: PluginGrants;
  /** #1440 slice 3: the hosts each granted secret slot may go to (the manifest's `secrets[].hosts`, as the owner approved them). A slot
   *  named here but not in `grants.secrets` is never filled. #1440 slice 3b [automapal-orcie-be]: a `"url": true` slot has no hosts and
   *  `urlHost`, the host the owner approved for its URL; `fetch` reaches it only as the whole URL `{{secret:NAME}}`. */
  readonly secretSlots?: readonly { readonly name: string; readonly hosts: readonly string[]; readonly urlHost?: string }[];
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
}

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
}
interface LinkState { readonly pluginId: string; readonly id: string; readonly sessionKey: string; readonly personId: string; readonly expires: number }

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** plugins-settings-ui.md §6: the page gives these core codes their own text, so a plugin may not borrow them. */
const CORE_LINK_CODES: ReadonlySet<string> = new Set(["state_expired", "state_used", "other_session", "plugin_unavailable"]);
const errCode = (e: unknown) => (e instanceof PluginRpcError ? e.code : "error");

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
    r = { proc, rpc, channels: new Set(), signin: new Map(), hooks: new Map(), ready: false, waiters: [], stderrTail: "" };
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
    slots.set(p.pluginId, { plugin: p, status: enabled ? "stopped" : "disabled", crashes: [], log: "", window: { start: now(), bytes: 0, capped: false } });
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
    disable(pluginId) { stop(slotOf(pluginId), "disabled"); },
    remove(pluginId) {
      const s = slotOf(pluginId);
      stop(s, "disabled");
      for (const e of s.plugin.grants.ports.notify ?? []) {
        try { deps.prefs.forgetChannel(pluginChannelId(pluginId, e.id)); } catch { /* not a valid id, so never registered */ }
      }
      for (const [k, v] of states) if (v.pluginId === pluginId) states.delete(k);
      deps.store.dropLinks(pluginId);
      deps.store.dropKv(pluginId);
      deps.store.dropQueue(pluginId);
      deps.store.dropInstall(pluginId);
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
  };
}
