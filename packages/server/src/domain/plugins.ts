// #1440 slice 5: the plugin host's owner actions — install, approve, enable, disable, update and remove — and their audit lines
// (docs/design/plugin-host.md §7, §8, §10 item 5) [automapal-orcie-be-2]. The routes in server.ts call these after the owner gate.
// The supervisor (slice 2) plugs in through `PluginHooks`: this file never runs a container itself, it only decides what may run,
// with which grants, and keeps the notifier and the stored state in step with it.
import { randomBytes } from "node:crypto";
import type { PluginBadge, PluginGrants, PluginManifest, PluginPeopleGrant, PluginPorts, PluginSecretSlot } from "@orcie/contract";
import { PLUGIN_SECRET_NAME } from "@orcie/contract";
import { checkPackage, type CheckOptions } from "@orcie/plugin-sdk";
import type { AuditLog, NotificationPrefs } from "../ports.js";
import type { Notifier } from "./notifications.js";
import { pluginChannelId } from "./plugin-channel.js";
import type { PluginRecord, PluginStore, PluginVersion } from "../adapters/plugin-store.js";

/** What the supervisor does for the host. Every hook is optional, so the routes work (and are tested) before the supervisor lands. */
export interface PluginHooks {
  /** Starts the container and resolves once it sent `ready`; throws when it didn't. It registers the notify channels itself. */
  start?(p: { id: string; installId: string; version: string; manifest: PluginManifest; grants: PluginGrants; packagePath: string }): Promise<void> | void;
  /** Stops the container. Must not throw for one that isn't running. */
  stop?(id: string): Promise<void> | void;
  /** Ends the sessions that came from this plugin's sign-in (§7 Disable step 5). */
  revokeSessions?(id: string): void;
  /** Person ids whose only sign-in method is this plugin: the warning before Disable (§7). */
  signinOnly?(id: string): string[];
  /** Remove: drops the plugin's kv, people links and queued forgets. */
  remove?(p: { id: string; installId: string }): Promise<void> | void;
}

export type PluginResult<T> = { ok: true; status: number; value: T } | { ok: false; status: number; code: string };

export interface PluginVersionView {
  readonly version: string; readonly digest: string; readonly badge: PluginBadge; readonly name: string; readonly author: string;
  readonly ports: PluginPorts; readonly net: readonly string[]; readonly secrets: readonly PluginSecretSlot[];
  readonly people: readonly PluginPeopleGrant[]; readonly grants?: PluginGrants;
  /** On a pending version: the id Review loads it by (plugins-settings-ui.md §2, §11 item 8). */
  readonly pendingId?: string;
}
/** What the upload answers and Review loads again (plugins-settings-ui.md §8). */
export interface PluginUploadView {
  readonly pendingId: string; readonly manifest: PluginManifest; readonly badge: PluginBadge;
  readonly update?: { readonly from: string; readonly moreGrants: boolean; readonly newGrants: PluginGrants };
}
/** A pending upload lives this long; then Review and approve answer 410 expired and the server drops it (plugins-settings-ui.md §8). */
export const PENDING_UPLOAD_MS = 30 * 60_000;
/** What an owner sees. Never a secret value: only which slots are filled. */
export interface PluginView {
  readonly id: string; readonly enabled: boolean; readonly authorKey?: string;
  readonly current?: PluginVersionView; readonly pending?: PluginVersionView; readonly secretsSet: readonly string[];
}

export interface PluginHost {
  list(): PluginView[];
  install(bytes: Uint8Array, signature?: Uint8Array): Promise<PluginResult<PluginView>>;
  approve(id: string, body: unknown): Promise<PluginResult<PluginView>>;
  enable(id: string, by: string): Promise<PluginResult<PluginView>>;
  disable(id: string, by: string): Promise<PluginResult<PluginView & { noOtherSignin: string[] }>>;
  update(id: string, bytes: Uint8Array, signature: Uint8Array | undefined, opts: { downgrade: boolean }): Promise<PluginResult<PluginView & { held: boolean }>>;
  remove(id: string): Promise<PluginResult<{ id: string }>>;
  /** Review: the pending upload by its id; 404 for an unknown id, 410 expired (dropping it) after 30 minutes. */
  review(pendingId: string): Promise<PluginResult<PluginUploadView>>;
}

// ---- semver order (the SDK only validates) ----
const parseV = (v: string) => {
  const [core, pre] = v.split("+")[0]!.split(/-(.*)/s) as [string, string | undefined];
  return { nums: core.split(".").map(Number), pre: pre === undefined ? [] : pre.split(".") };
};
/** Semver 2.0.0 precedence: release numbers, then a prerelease below the release, then the prerelease ids one by one. */
export function compareVersions(a: string, b: string): number {
  const x = parseV(a), y = parseV(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i]! - y.nums[i]!;
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// ---- grants ----
/** Everything the manifest asks for. */
export function requestedGrants(m: PluginManifest): PluginGrants {
  return { ports: m.ports, net: [...m.net], secrets: (m.secrets ?? []).map((s) => s.name), people: [...(m.people ?? [])] };
}
const sub = (a: readonly string[], b: readonly string[]) => a.every((x) => b.includes(x));
const portKeys = (p: PluginPorts) => ({
  signin: (p.signin ?? []).map((e) => e.id), notify: (p.notify ?? []).map((e) => `${e.id}${e.link ? "+link" : ""}`), hooks: (p.hooks ?? []).map((e) => e.path),
});
/** True when `a` needs nothing that `b` doesn't already hold (§7 Update: "same or fewer grants"). */
export function grantsWithin(a: PluginGrants, b: PluginGrants): boolean {
  const pa = portKeys(a.ports), pb = portKeys(b.ports);
  return sub(a.net, b.net) && sub(a.secrets, b.secrets) && sub(a.people, b.people) && sub(pa.signin, pb.signin) && sub(pa.notify, pb.notify) && sub(pa.hooks, pb.hooks);
}
/** What `a` asks for that `b` doesn't hold: the update's `newGrants` (plugins-settings-ui.md §8). */
function grantsBeyond(a: PluginGrants, b: PluginGrants): PluginGrants {
  const pb = portKeys(b.ports);
  const ports: PluginPorts = {
    ...((a.ports.signin ?? []).some((e) => !pb.signin.includes(e.id)) ? { signin: (a.ports.signin ?? []).filter((e) => !pb.signin.includes(e.id)) } : {}),
    ...((a.ports.notify ?? []).some((e) => !pb.notify.includes(`${e.id}${e.link ? "+link" : ""}`)) ? { notify: (a.ports.notify ?? []).filter((e) => !pb.notify.includes(`${e.id}${e.link ? "+link" : ""}`)) } : {}),
    ...((a.ports.hooks ?? []).some((e) => !pb.hooks.includes(e.path)) ? { hooks: (a.ports.hooks ?? []).filter((e) => !pb.hooks.includes(e.path)) } : {}),
  };
  return { ports, net: a.net.filter((x) => !b.net.includes(x)), secrets: a.secrets.filter((x) => !b.secrets.includes(x)), people: a.people.filter((x) => !b.people.includes(x)) };
}
const notifyChannels = (id: string, g: PluginGrants | undefined) => (g?.ports.notify ?? []).map((e) => pluginChannelId(id, e.id));
/** `<id> <version> net: a, b; secrets: N; ports: signin, notify, hooks[; people: link]` (§7). */
function grantsLine(id: string, version: string, g: PluginGrants): string {
  const ports = (["signin", "notify", "hooks"] as const).filter((k) => (g.ports[k]?.length ?? 0) > 0);
  const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");
  return `${id} ${version} net: ${list(g.net)}; secrets: ${g.secrets.length}; ports: ${list(ports)}${g.people.length ? `; people: ${g.people.join(", ")}` : ""}`;
}

const APPROVE_KEYS = new Set(["version", "digest", "grants", "secrets", "acceptUnsigned"]);
const GRANT_KEYS = new Set(["net", "secrets", "people", "ports"]);
const PORT_KEYS = new Set(["signin", "notify", "hooks"]);
const SECRET_VALUE_MAX = 8192;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 64 && v.every((x) => typeof x === "string");

/** Turns the owner's ticks into grants; undefined fields mean "all it asks for". A code when the body is bad or asks for more. */
function pickGrants(m: PluginManifest, raw: unknown): PluginGrants | string {
  const want = requestedGrants(m);
  if (raw === undefined) return want;
  if (!isObj(raw) || Object.keys(raw).some((k) => !GRANT_KEYS.has(k))) return "bad_body";
  for (const k of ["net", "secrets", "people"] as const) if (raw[k] !== undefined && !strList(raw[k])) return "bad_body";
  const net = (raw.net as string[] | undefined) ?? want.net, secrets = (raw.secrets as string[] | undefined) ?? want.secrets;
  const people = (raw.people as string[] | undefined) ?? want.people;
  if (!sub(net, want.net) || !sub(secrets, want.secrets) || !sub(people, want.people as string[])) return "grant_not_requested";
  let ports: PluginPorts = m.ports;
  if (raw.ports !== undefined) {
    const p = raw.ports;
    if (!isObj(p) || Object.keys(p).some((k) => !PORT_KEYS.has(k)) || Object.values(p).some((v) => !strList(v))) return "bad_body";
    const pick = <E extends { id?: string; path?: string }>(k: "signin" | "notify" | "hooks", entries: readonly E[] | undefined): E[] | string => {
      const ids = p[k] as string[] | undefined;
      if (ids === undefined) return [...(entries ?? [])];
      const key = (e: E) => (k === "hooks" ? e.path : e.id) as string;
      if (!sub(ids, (entries ?? []).map(key))) return "grant_not_requested";
      return (entries ?? []).filter((e) => ids.includes(key(e)));
    };
    const signin = pick("signin", m.ports.signin), notify = pick("notify", m.ports.notify), hooks = pick("hooks", m.ports.hooks);
    for (const x of [signin, notify, hooks]) if (typeof x === "string") return x;
    ports = {
      ...((signin as unknown[]).length ? { signin: signin as never } : {}),
      ...((notify as unknown[]).length ? { notify: notify as never } : {}),
      ...((hooks as unknown[]).length ? { hooks: hooks as never } : {}),
    };
  }
  return { ports, net: [...new Set(net)], secrets: [...new Set(secrets)], people: [...new Set(people)] as PluginPeopleGrant[] };
}

export function createPluginHost(o: {
  store: PluginStore; audit: AuditLog; notifier: Notifier; prefs: NotificationPrefs; now: () => Date;
  orcieKeys?: CheckOptions["orcieKeys"];
  hooks?: PluginHooks;
}): PluginHost {
  const { store, notifier, prefs } = o;
  const hooks = o.hooks ?? {};
  const busy = new Set<string>();
  const audit = (kind: string, detail: string) => { o.audit.record({ kind, detail }, o.now()); };
  const fail = (status: number, code: string): { ok: false; status: number; code: string } => ({ ok: false, status, code });
  const refuse = (id: string | undefined, status: number, code: string) => { audit("plugin.refused", `${id ?? "-"} ${code}`); return fail(status, code); };

  const vview = (v: PluginVersion): PluginVersionView => ({
    version: v.version, digest: v.digest, badge: v.badge, name: v.manifest.name, author: v.manifest.author, ports: v.manifest.ports,
    net: v.manifest.net, secrets: v.manifest.secrets ?? [], people: v.manifest.people ?? [], ...(v.grants ? { grants: v.grants } : {}),
    ...(v.pendingId ? { pendingId: v.pendingId } : {}),
  });
  /** A new pending upload: its Review id and when it came. */
  const fresh = () => ({ pendingId: randomBytes(16).toString("base64url"), uploadedAt: o.now().toISOString() });
  const expired = (v: PluginVersion) => v.uploadedAt !== undefined && o.now().getTime() - Date.parse(v.uploadedAt) >= PENDING_UPLOAD_MS;
  /** Drops an expired pending upload: its package, and the whole row when nothing was ever approved (plugins-settings-ui.md §2). */
  const expire = async (r: PluginRecord): Promise<{ ok: false; status: number; code: string }> => {
    const p = r.pending!;
    if (r.current) { store.dropPackage(r.id, p.version); store.put({ ...r, pending: undefined }); }
    else { await hooks.remove?.({ id: r.id, installId: r.installId }); store.remove(r.id); }
    audit("plugin.expired", `${r.id} ${p.version} ${p.badge}${r.current ? "" : " row dropped"}`);
    return fail(410, "expired");
  };
  /** Approval drops the pending-only fields. */
  const approved = (p: PluginVersion, grants: PluginGrants): PluginVersion => {
    const { pendingId: _i, uploadedAt: _u, ...v } = p;
    return { ...v, grants };
  };
  const view = (r: PluginRecord): PluginView => ({
    id: r.id, enabled: r.enabled, ...(r.authorKey ? { authorKey: r.authorKey } : {}),
    ...(r.current ? { current: vview(r.current) } : {}), ...(r.pending ? { pending: vview(r.pending) } : {}), secretsSet: store.secretNames(r.id),
  });
  const startArgs = (r: PluginRecord, v: PluginVersion) => ({
    id: r.id, installId: r.installId, version: v.version, manifest: v.manifest, grants: v.grants!, packagePath: store.packagePath(r.id, v.version),
  });
  /** Stops the running version and takes its channels off the notifier (members' choices stay). */
  const stopRunning = async (r: PluginRecord) => {
    await hooks.stop?.(r.id);
    for (const ch of notifyChannels(r.id, r.current?.grants)) notifier.unregister(ch);
  };
  /** Swaps a running plugin to `next`: stop the old, start the new, and on a failed start bring the old one back (§7 Update). */
  const swap = async (r: PluginRecord, next: PluginVersion): Promise<boolean> => {
    await stopRunning(r);
    try { await hooks.start?.(startArgs(r, next)); return true; } catch {
      for (const ch of notifyChannels(r.id, next.grants)) notifier.unregister(ch);
      await hooks.stop?.(r.id);
      try { await hooks.start?.(startArgs(r, r.current!)); } catch { store.put({ ...r, enabled: false }); }
      return false;
    }
  };
  /** Runs `fn` with the id marked busy, so two owner tabs can't interleave a swap. */
  const exclusive = async <T>(id: string, fn: () => Promise<PluginResult<T>>): Promise<PluginResult<T>> => {
    if (busy.has(id)) return fail(409, "busy");
    busy.add(id);
    try { return await fn(); } finally { busy.delete(id); }
  };
  const check = (bytes: Uint8Array, signature: Uint8Array | undefined, pinnedAuthorKey?: string) =>
    checkPackage(bytes, { ...(signature ? { signature } : {}), ...(o.orcieKeys ? { orcieKeys: o.orcieKeys } : {}), ...(pinnedAuthorKey ? { pinnedAuthorKey } : {}) });

  return {
    list: () => store.list().map(view),

    install: async (bytes, signature) => {
      const c = check(bytes, signature);
      if (!c.ok) return refuse(undefined, 400, c.code);
      const m = c.manifest;
      return exclusive(m.id, async () => {
        if (store.get(m.id)) return refuse(m.id, 409, "already_installed");
        store.savePackage(m.id, m.version, bytes, signature);
        const r: PluginRecord = {
          id: m.id, installId: randomBytes(16).toString("base64url"), ...(c.authorKey ? { authorKey: c.authorKey } : {}),
          pending: { version: m.version, digest: c.digest, badge: c.badge, manifest: m, ...fresh() }, enabled: false,
        };
        store.put(r);
        audit("plugin.installed", `${m.id} ${m.version} ${c.badge}`);
        return { ok: true, status: 201, value: view(r) };
      });
    },

    approve: (id, body) => exclusive(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (!isObj(body) || Object.keys(body).some((k) => !APPROVE_KEYS.has(k))) return fail(400, "bad_body");
      if (typeof body.version !== "string" || typeof body.digest !== "string") return fail(400, "bad_body");
      if (body.acceptUnsigned !== undefined && typeof body.acceptUnsigned !== "boolean") return fail(400, "bad_body");
      const p = r.pending;
      if (!p) return fail(409, "nothing_pending");
      if (p.version !== body.version) return fail(409, "version_mismatch");
      // The owner approves the bytes they reviewed, not whatever was uploaded under that version since (lead #6496).
      if (p.digest !== body.digest) return fail(409, "digest_mismatch");
      if (expired(p)) return expire(r);
      if (p.badge === "unsigned" && body.acceptUnsigned !== true) return fail(400, "unsigned_not_accepted");
      const g = pickGrants(p.manifest, body.grants);
      if (typeof g === "string") return fail(400, g);
      const secrets = body.secrets ?? {};
      if (!isObj(secrets)) return fail(400, "bad_body");
      for (const [name, v] of Object.entries(secrets)) {
        if (!PLUGIN_SECRET_NAME.test(name) || typeof v !== "string" || v === "" || v.length > SECRET_VALUE_MAX) return fail(400, "bad_body");
        if (!g.secrets.includes(name)) return fail(400, "secret_not_granted");
      }
      const next = approved(p, g);
      if (r.enabled && r.current && !(await swap(r, next))) return refuse(id, 502, "start_failed");
      for (const [name, v] of Object.entries(secrets)) { store.setSecret(id, name, v as string); audit("plugin.secret.set", `${id} ${name}`); }
      for (const name of store.secretNames(id)) if (!g.secrets.includes(name)) store.dropSecret(id, name);
      const done: PluginRecord = { ...r, current: next, pending: undefined };
      store.put(done);
      audit("plugin.approved", grantsLine(id, next.version, g));
      return { ok: true, status: 200, value: view(done) };
    }),

    enable: (id, by) => exclusive(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (!r.current) return fail(409, "not_approved");
      if (r.enabled) return { ok: true, status: 200, value: view(r) };
      try { await hooks.start?.(startArgs(r, r.current)); } catch {
        for (const ch of notifyChannels(id, r.current.grants)) notifier.unregister(ch);
        return refuse(id, 502, "start_failed");
      }
      const on = { ...r, enabled: true };
      store.put(on);
      audit("plugin.enabled", `${id} by ${by}`);
      return { ok: true, status: 200, value: view(on) };
    }),

    disable: (id, by) => exclusive<PluginView & { noOtherSignin: string[] }>(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      const noOtherSignin = hooks.signinOnly?.(id) ?? [];
      if (!r.enabled) return { ok: true, status: 200, value: { ...view(r), noOtherSignin } };
      await stopRunning(r);
      hooks.revokeSessions?.(id);
      const off = { ...r, enabled: false };
      store.put(off);
      audit("plugin.disabled", `${id} by ${by}`);
      return { ok: true, status: 200, value: { ...view(off), noOtherSignin } };
    }),

    update: (id, bytes, signature, opts) => exclusive<PluginView & { held: boolean }>(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      const c = check(bytes, signature, r.authorKey);
      if (!c.ok) return refuse(id, 400, c.code);
      const m = c.manifest;
      if (m.id !== id) return refuse(id, 400, "id_mismatch");
      const base = r.current ?? r.pending!;
      const order = compareVersions(m.version, base.version);
      // Against the pending version too: a second upload of it must not swap the bytes under the owner's review (lead #6496).
      if (order === 0 || (r.pending && compareVersions(m.version, r.pending.version) === 0)) return fail(409, "same_version");
      if (order < 0 && !opts.downgrade) return fail(409, "downgrade");
      store.savePackage(id, m.version, bytes, signature);
      const v: PluginVersion = { version: m.version, digest: c.digest, badge: c.badge, manifest: m };
      const want = requestedGrants(m);
      const keys = c.authorKey && !r.authorKey ? { authorKey: c.authorKey } : {};
      // Held: nothing approved yet, an unsigned package, or a new host, slot, port or people grant (§7, §8).
      if (!r.current?.grants || c.badge === "unsigned" || !grantsWithin(want, r.current.grants)) {
        const held: PluginRecord = { ...r, ...keys, pending: { ...v, ...fresh() } };
        store.put(held);
        audit("plugin.updated", `${id} ${m.version} ${c.badge} held`);
        return { ok: true, status: 202, value: { ...view(held), held: true } };
      }
      const next: PluginVersion = { ...v, grants: want };
      if (r.enabled && !(await swap(r, next))) return refuse(id, 502, "start_failed");
      for (const name of store.secretNames(id)) if (!want.secrets.includes(name)) store.dropSecret(id, name);
      const done: PluginRecord = { ...r, ...keys, current: next, pending: undefined };
      store.put(done);
      audit("plugin.updated", `${id} ${m.version} ${c.badge}`);
      return { ok: true, status: 200, value: { ...view(done), held: false } };
    }),

    remove: (id) => exclusive(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (r.enabled) { await stopRunning(r); hooks.revokeSessions?.(id); }
      // Every channel id either version could have registered, so a later install of the same id starts off for everyone (§7).
      const channels = new Set([r.current, r.pending].flatMap((v) => (v ? (v.manifest.ports.notify ?? []).map((e) => pluginChannelId(id, e.id)) : [])));
      for (const ch of channels) { notifier.unregister(ch); prefs.forgetChannel(ch); }
      await hooks.remove?.({ id, installId: r.installId });
      store.remove(id);
      audit("plugin.removed", `${id} ${(r.current ?? r.pending)!.version} ${(r.current ?? r.pending)!.badge}`);
      return { ok: true, status: 200, value: { id } };
    }),

    review: async (pendingId) => {
      const hit = pendingId ? store.list().find((r) => r.pending?.pendingId === pendingId) : undefined;
      if (!hit) return fail(404, "not_found");
      return exclusive<PluginUploadView>(hit.id, async () => {
        const r = store.get(hit.id);
        const p = r?.pending;
        if (!r || !p || p.pendingId !== pendingId) return fail(404, "not_found");
        if (expired(p)) return expire(r);
        const update = r.current?.grants
          ? { update: { from: r.current.version, moreGrants: !grantsWithin(requestedGrants(p.manifest), r.current.grants), newGrants: grantsBeyond(requestedGrants(p.manifest), r.current.grants) } }
          : {};
        return { ok: true, status: 200, value: { pendingId, manifest: p.manifest, badge: p.badge, ...update } };
      });
    },
  };
}
