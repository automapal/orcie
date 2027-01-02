// #1440 slice 5: the plugin host's owner actions and their audit lines (docs/design/plugin-host.md §7, §8, §10 item 5), in the
// shape the Settings UI reads (plugins-settings-ui.md §8) [automapal-orcie-be-2]. The routes in server.ts call these after the
// owner and two-step gates. An upload never applies anything: it is kept as the record's `pending` version under a random
// `pendingId`, and only approve with that id installs or swaps it. The supervisor (slice 2) plugs in through `PluginHooks`: this
// file never runs a container itself, it only decides what may run, with which grants, and keeps the notifier and the store in step.
import { randomBytes } from "node:crypto";
import type { PluginBadge, PluginChatChannelEntry, PluginSetting, PluginGrants, PluginManifest, PluginPeopleGrant, PluginPorts, PluginToolDecl } from "@orcie/contract";
import { PLUGIN_API_VERSION, PLUGIN_SECRET_NAME } from "@orcie/contract";
import { checkPackage, type CheckOptions, type RefusedPackage } from "@orcie/plugin-sdk";
import type { AuditLog, ChannelReach, NotificationPrefs, PluginInstallSettings, PluginTarget } from "../ports.js";
import type { Notifier } from "./notifications.js";
import { pluginChannelId } from "./plugin-channel.js";
import type { PendingVersion, PluginRecord, PluginStore, PluginVersion } from "../adapters/plugin-store.js";
import { parseKey } from "../adapters/plugin-oauth.js";
import { checkUrlSlot, planSecretsPut, urlGrantText, type UrlSlotDeps, type UrlSlotReason } from "../adapters/plugin-url-slot.js";

/** What the supervisor reports for a plugin that is on (§3); absent means it is running. */
export interface PluginRunStatus { readonly state: "starting" | "running" | "restarting" | "failing"; readonly restartTry?: number; readonly exitCode?: number }

/**
 * What `start` gets. `secretSlots` are the granted slots with their hosts; a `"url": true` slot carries `urlHost`, the host the
 * owner approved for it (#6728), and no `urlHost` until one is. [automapal-orcie-be-4]
 */
export interface PluginStartArgs {
  readonly id: string; readonly installId: string; readonly version: string; readonly digest: string; readonly manifest: PluginManifest;
  readonly grants: PluginGrants; readonly packagePath: string;
  readonly secretSlots: readonly { readonly name: string; readonly hosts: readonly string[]; readonly urlHost?: string; readonly key?: true }[];
}

/** What the supervisor does for the host. Every hook is optional, so the routes work (and are tested) before the supervisor lands. */
export interface PluginHooks {
  /** Starts the container and resolves once it sent `ready`; throws when it didn't. It registers the notify channels itself. */
  start?(p: PluginStartArgs): Promise<void> | void;
  /** Stops the container. Must not throw for one that isn't running. */
  stop?(id: string): Promise<void> | void;
  /** Ends the sessions that came from this plugin's sign-in (§7 Disable step 5). */
  revokeSessions?(id: string): void;
  /** Person ids whose only sign-in method is this plugin: the warning before Disable (§7). */
  signinOnly?(id: string): string[];
  /** Remove: drops the plugin's kv, people links and queued forgets. */
  remove?(p: { id: string; installId: string }): Promise<void> | void;
  /** #1795 §14.3 [automapal-orcie-be-4]: an install slot was set or cleared (`oauth.token` forgets its cached answers). */
  secretChanged?(id: string): void;
  /** False when Docker isn't there, so nothing can run (plugins-settings-ui.md §9.1). Absent means it is. */
  docker?(): boolean;
  /** The supervisor's state for an enabled plugin. */
  status?(id: string): PluginRunStatus | undefined;
  /**
   * #1601 §3.1 [automapal-orcie-be-2]: whether a `messages` entry may post here: the room exists and isn't a mirror, a DM or
   * archived; with `parentSeq`, that is one of its top-level posts. Absent: no target can be set.
   */
  targetOk?(conversationId: string, parentSeq?: number): boolean;
  /** Sets (or with undefined clears) an entry's target. */
  setTarget?(id: string, entryId: string, t: PluginTarget | undefined): void;
  /** The plugin's targets by entry id. */
  targets?(id: string): ReadonlyMap<string, PluginTarget>;
  /** #1601 §5 [automapal-orcie-be-4]: the agents that have at least one of this plugin's tools ticked, in id order. */
  tickedAgents?(id: string): string[];
  /** #2038 §6.2 [automapal-orcie-be]: the install form's saved answers (the runtime store). Without both, saving answers 503. */
  installSettings?(id: string): PluginInstallSettings | undefined;
  setInstallSettings?(id: string, s: PluginInstallSettings): void;
  /** Whether this Orcie is registered with the cloud now; absent means it is not, so a `needs: "cloud"` option is refused. */
  registered?(): boolean;
  /** The plugin's pairing/on/broken bindings that carry this reach (NULL reads as `own`), by id. */
  reachBindings?(id: string, reach: ChannelReach): string[];
  /** Revokes these bindings (a confirmed mode change), as the owner's revoke does. */
  revokeBindings?(id: string, bindingIds: readonly string[], by: string): Promise<void> | void;
  /** Remove: drops every agent's ticks for this plugin's tools; the agents that had any. */
  dropTicks?(id: string): string[];
  /** A room's title, for the Remove confirm (§7); undefined when it is gone. */
  roomTitle?(conversationId: string): string | undefined;
  /** #1601 §5 [automapal-orcie-be-3]: Disable and Remove answer the approvals pending for its tools "denied: plugin disabled". */
  denyApprovals?(id: string): void;
  /**
   * #1601 §4.4 [automapal-orcie-be-3]: an approved update changed the tools. Every agent keeps ticks only for `keep` (a dropped tool
   * loses them), and each tool in `held` (its label, description or inputSchema changed) is held at write until the owner looks again.
   */
  toolsChanged?(id: string, keep: readonly string[], held: readonly string[]): void;
}

export type PluginFailure = { ok: false; status: number; code: string; field?: string; range?: string; reason?: UrlSlotReason; count?: number };
export type PluginResult<T> = { ok: true; status: number; value: T } | PluginFailure;

export type PluginState = "off" | "starting" | "running" | "restarting" | "failing" | "needsDocker" | "unapproved";
/** `url` marks an owner-set URL slot (#6728); `urlHost` is the host the owner approved for it, absent until one is. */
export interface PluginSlotView {
  readonly name: string; readonly label: string; readonly hosts: readonly string[]; readonly url?: true; readonly urlHost?: string;
  /** #1795 §14.1 [automapal-orcie-be-4]: an RS256 key slot (the owner pastes `{clientId, privateKey, keyId?}`). */
  readonly key?: "rs256";
  readonly set: boolean; readonly setAt?: string;
}
/** One row of the Settings list (plugins-settings-ui.md §8). Never a secret value: only which slots are filled, and when. */
export interface PluginRow {
  readonly id: string; readonly name: string; readonly version: string; readonly author: string; readonly badge: PluginBadge;
  readonly state: PluginState; readonly restartTry?: number; readonly exitCode?: number; readonly signInOnly: number;
  readonly grants: PluginGrants; readonly slots: readonly PluginSlotView[];
  /** An update that asks for more grants, waiting for the owner; the old version keeps running. */
  readonly held?: { readonly version: string; readonly newGrants: PluginGrants };
  /** The upload waiting for approve, for **Review** and **Review update**. */
  readonly pendingId?: string;
  /** #1601 §3.1: each granted `messages` entry's target, if it has one. */
  readonly targets?: readonly { readonly entry: string; readonly conversationId: string; readonly parentSeq?: number; readonly asMember: boolean }[];
  /**
   * #1601 §7 [automapal-orcie-be-4]: what the Remove confirm counts: the plugin's tools, the agents that have any ticked, and the
   * titles of the rooms its entries post in ("" when none). Only on a plugin with tools or a `messages` entry.
   */
  readonly removes?: { readonly tools: number; readonly agents: number; readonly room: string };
}
/** What an upload answers, and what `GET packages/:pendingId` answers again. */
export interface PluginUpload {
  readonly pendingId: string; readonly manifest: PluginManifest; readonly badge: PluginBadge;
  readonly update?: { readonly from: string; readonly moreGrants: boolean; readonly newGrants: PluginGrants };
}

export interface PluginHost {
  list(): { docker: boolean; plugins: PluginRow[] };
  /**
   * `via` is how the package came (#1538, plugin-store.md §5): `"store"` for a store install, `"store auto"` for §5.2's auto-update.
   * It marks the pending version `source: "store"` and ends the audit line.
   */
  upload(bytes: Uint8Array, signature?: Uint8Array, via?: "store" | "store auto"): Promise<PluginResult<PluginUpload>>;
  getPending(pendingId: string): PluginResult<PluginUpload>;
  cancel(pendingId: string): Promise<PluginResult<undefined>>;
  approve(id: string, body: unknown, by: string): Promise<PluginResult<PluginRow>>;
  enable(id: string, by: string): Promise<PluginResult<PluginRow>>;
  disable(id: string, by: string): Promise<PluginResult<PluginRow>>;
  remove(id: string): Promise<PluginResult<undefined>>;
  /** #1601 §3.1: the owner changes (or with `target: null` clears) one `messages` entry's target. */
  setTarget(id: string, entryId: string, body: unknown, by: string): Promise<PluginResult<PluginRow>>;
  /** A URL slot's value is checked first (400 `url_refused`); a host other than the approved one is held (202 `{held: true}`), nothing saved. */
  setSecret(id: string, name: string, body: unknown): Promise<PluginResult<{ name: string; set: true; setAt: string } | { held: true }>>;
  clearSecret(id: string, name: string): PluginResult<{ name: string; set: false }>;
  /** #2038 §6.2: the saved install answers; each choice's first option that needs nothing (and `own`) until the owner saves. */
  getSettings(id: string): PluginResult<PluginSettingsView>;
  /**
   * #2038 §6.2 [automapal-orcie-be]: saves the install form `{values: {<setting id>: string}, confirm?: true}`. Each choice must name
   * one of its options; a `needs: "cloud"` one is refused while unregistered (409 `not_registered`). A `when` field is required
   * (400 `missing`, `field`) only while its condition holds, and ignored otherwise; a secret field is written to its slot (it may
   * be left out when the slot is set already). A mode change that would strand bindings of the old reach answers 409
   * `confirm_needed` with their `count`; with `confirm: true` they are revoked. Nothing is saved on any refusal.
   */
  saveSettings(id: string, body: unknown, by: string): Promise<PluginResult<PluginSettingsView | { held: true }>>;
  audit(id: string): { lines: { at: string; kind: string; detail: string }[] };
}

/** What GET/PUT /api/plugins/:id/settings answer. `secrets`: the secret settings whose slot holds a value. */
export interface PluginSettingsView extends PluginInstallSettings { readonly secrets: readonly string[]; readonly revoked?: number }

/** An upload that isn't approved within this long is dropped (§8), unless it is a held update (§3: "Not now" keeps it). */
export const PLUGIN_PENDING_MS = 30 * 60_000;
export const PLUGIN_AUDIT_LINES = 100;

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

// ---- tools (#1601 §4.4) [automapal-orcie-be-3] ----
const toolJson = (t: PluginToolDecl): string => canonical({ label: t.label, description: t.description, inputSchema: t.inputSchema });
const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v) ?? "null";
/** How `after`'s tools differ from `before`'s: names new in `after`, names in both whose label, description or inputSchema changed. */
export function toolChanges(before: readonly PluginToolDecl[] | undefined, after: readonly PluginToolDecl[] | undefined): { added: string[]; changed: string[] } {
  const was = new Map((before ?? []).map((t) => [t.name, t]));
  const added: string[] = [], changed: string[] = [];
  for (const t of after ?? []) {
    const o = was.get(t.name);
    if (!o) added.push(t.name);
    else if (toolJson(o) !== toolJson(t)) changed.push(t.name);
  }
  return { added, changed };
}

// ---- grants ----
/** Everything the manifest asks for. */
export function requestedGrants(m: PluginManifest): PluginGrants {
  return { ports: m.ports, net: [...m.net], secrets: (m.secrets ?? []).map((s) => s.name), people: [...(m.people ?? [])] };
}
const sub = (a: readonly string[], b: readonly string[]) => a.every((x) => b.includes(x));
const portKeys = (p: PluginPorts) => ({
  signin: (p.signin ?? []).map((e) => e.id), notify: (p.notify ?? []).map((e) => `${e.id}${e.link ? "+link" : ""}`), hooks: (p.hooks ?? []).map((e) => e.path),
  messages: (p.messages ?? []).map(msgKey), channels: (p.channels ?? []).map((e) => e.id),
  channelHooks: (p.channels ?? []).filter((e) => e.hook !== undefined).map(chanHookKey), channelSecrets: (p.channels ?? []).flatMap(chanSecretKeys),
  channelJwt: (p.channels ?? []).filter((e) => e.jwt !== undefined).map(chanJwtKey),
  channelCloud: (p.channels ?? []).filter((e) => e.cloud !== undefined).map(chanCloudKey),
});
/**
 * #1662 [automapal-orcie-be-3]: a chat channel's hook and each of its per-binding secret slots (name and hosts) are grants of their own,
 * so an update that adds a channel, points one at another hook, or adds or widens one of its slots is held for the owner (d1662 §2).
 */
const chanHookKey = (e: PluginChatChannelEntry) => `${e.id}>${e.hook ?? ""}`;
const chanSecretKeys = (e: PluginChatChannelEntry) =>
  (e.secrets ?? []).map((s) => `${e.id}/${s.name}=${s.key === "rs256" ? "key:rs256" : s.hosts ? [...s.hosts].sort().join("+") : "audience"}`);
/** #1795 §14.1 [automapal-orcie-be]: who signs a channel's events is a grant too; adding or changing `jwt` holds the update. */
const chanJwtKey = (e: PluginChatChannelEntry) => `${e.id}>${e.jwt ? `${e.jwt.issuer} ${e.jwt.jwksUrl}` : ""}`;
/** #2038 §6.2 [automapal-orcie-fe-3]: which cloud may feed a channel is a grant too; adding or changing `cloud` holds the update. */
const chanCloudKey = (e: PluginChatChannelEntry) => `${e.id}>${e.cloud ?? ""}`;
/** #1601: an entry that may also post as a member is a different grant from one that posts only as itself. */
const msgKey = (e: { id: string; as: readonly string[] }) => `${e.id}:${[...e.as].sort().join("+")}`;
/** True when `a` needs nothing that `b` doesn't already hold (§7 Update: "same or fewer grants"). */
export function grantsWithin(a: PluginGrants, b: PluginGrants): boolean {
  const pa = portKeys(a.ports), pb = portKeys(b.ports);
  return sub(a.net, b.net) && sub(a.secrets, b.secrets) && sub(a.people, b.people) && sub(pa.signin, pb.signin) && sub(pa.notify, pb.notify) && sub(pa.hooks, pb.hooks)
    && sub(pa.messages, pb.messages) && sub(pa.channels, pb.channels) && sub(pa.channelHooks, pb.channelHooks) && sub(pa.channelSecrets, pb.channelSecrets) && sub(pa.channelJwt, pb.channelJwt)
    && sub(pa.channelCloud, pb.channelCloud);
}
/** What `a` asks for that `b` doesn't hold: the update card's "new" list. */
export function grantsBeyond(a: PluginGrants, b: PluginGrants): PluginGrants {
  const pb = portKeys(b.ports);
  const signin = (a.ports.signin ?? []).filter((e) => !pb.signin.includes(e.id));
  const notify = (a.ports.notify ?? []).filter((e) => !pb.notify.includes(`${e.id}${e.link ? "+link" : ""}`));
  const hooks = (a.ports.hooks ?? []).filter((e) => !pb.hooks.includes(e.path));
  const messages = (a.ports.messages ?? []).filter((e) => !pb.messages.includes(msgKey(e)));
  // A new channel is listed whole; a held one only with what is new on it: its hook when that moved, and its new or widened slots.
  const channels = (a.ports.channels ?? []).flatMap((e): PluginChatChannelEntry[] => {
    if (!pb.channels.includes(e.id)) return [e];
    const hook = e.hook !== undefined && !pb.channelHooks.includes(chanHookKey(e));
    const jwt = e.jwt !== undefined && !pb.channelJwt.includes(chanJwtKey(e));
    const cloud = e.cloud !== undefined && !pb.channelCloud.includes(chanCloudKey(e));
    const secrets = (e.secrets ?? []).filter((x) => !pb.channelSecrets.includes(chanSecretKeys({ ...e, secrets: [x] })[0]!));
    return hook || jwt || cloud || secrets.length
      ? [{ id: e.id, label: e.label, ...(hook ? { hook: e.hook } : {}), ...(jwt ? { jwt: e.jwt } : {}), ...(cloud ? { cloud: e.cloud } : {}), ...(secrets.length ? { secrets } : {}) }] : [];
  });
  return {
    ports: {
      ...(signin.length ? { signin } : {}), ...(notify.length ? { notify } : {}), ...(hooks.length ? { hooks } : {}), ...(messages.length ? { messages } : {}),
      ...(channels.length ? { channels } : {}),
    },
    net: a.net.filter((x) => !b.net.includes(x)), secrets: a.secrets.filter((x) => !b.secrets.includes(x)), people: a.people.filter((x) => !b.people.includes(x)),
  };
}
const notifyChannels = (id: string, g: PluginGrants | undefined) => (g?.ports.notify ?? []).map((e) => pluginChannelId(id, e.id));
/**
 * `<id> <version> net: a, b; secrets: N; [url: NAME=host, ...; ]ports: signin, notify, hooks, messages, channels[; people: link]` (§7). A URL slot's
 * approved host is on the line (#6728), never its path or query.
 */
function grantsLine(id: string, version: string, g: PluginGrants, urlHosts: Readonly<Record<string, string>> = {}): string {
  const ports = (["signin", "notify", "hooks", "messages", "channels"] as const).filter((k) => (g.ports[k]?.length ?? 0) > 0);
  const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");
  const urls = Object.entries(urlHosts).map(([n, h]) => urlGrantText(n, h));
  return `${id} ${version} net: ${list(g.net)}; secrets: ${g.secrets.length}; ${urls.length ? `${urls.join(", ")}; ` : ""}ports: ${list(ports)}${g.people.length ? `; people: ${g.people.join(", ")}` : ""}`;
}

/** `; messages: e→<conv>, f→none` for the approve line (§6): never a thread seq. */
function messagesLine(ids: readonly string[], targets: ReadonlyMap<string, PluginTarget> | undefined): string {
  return ids.length ? `; messages: ${ids.map((e) => `${e}→${targets?.get(e)?.conversationId ?? "none"}`).join(", ")}` : "";
}

// ---- refusal codes ----
const BAD_TAR = new Set(["gzip_invalid", "duplicate_path", "path_case_conflict", "path_conflict", "path_invalid", "link", "too_many_entries"]);
const BAD_MANIFEST = new Set(["manifest_missing", "manifest_json", "manifest_too_large", "entry_missing", "manifest_invalid"]);
const BAD_SIGNATURE = new Set(["signature_malformed", "author_signature_invalid", "author_key_missing"]);
/** The SDK's precise code as the UI's few (plugins-settings-ui.md §3). The precise one stays in the `plugin.refused` audit line. */
export function uploadRefusal(c: Pick<RefusedPackage, "code" | "problems">): { code: string; field?: string; range?: string } {
  if (c.code === "too_large") return { code: "too_big" };
  if (c.code.startsWith("tar_") || BAD_TAR.has(c.code)) return { code: "bad_tar" };
  if (c.code === "manifest_invalid" && c.problems?.some((p) => p.code === "api_unsupported" || p.code === "api_invalid"))
    return { code: "api_mismatch", range: `^${PLUGIN_API_VERSION.split(".")[0]}` };
  if (BAD_MANIFEST.has(c.code)) {
    const field = c.code === "entry_missing" ? "entry" : c.problems?.[0]?.path;
    return { code: "bad_manifest", ...(field ? { field } : {}) };
  }
  if (BAD_SIGNATURE.has(c.code)) return { code: "bad_signature" };
  if (c.code === "author_key_changed") return { code: "author_changed" };
  return { code: c.code };
}

const APPROVE_KEYS = new Set(["pendingId", "grants", "secrets", "acceptUnsigned", "messages"]);
const GRANT_KEYS = new Set(["net", "secrets", "people", "ports"]);
const PORT_KEYS = new Set(["signin", "notify", "hooks", "messages", "channels"]);
export const SECRET_VALUE_MAX = 8192;
const PENDING_ID = /^[A-Za-z0-9_-]{1,64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 64 && v.every((x) => typeof x === "string");
/** A port tick: its id (or hook path) as a word, or the manifest entry itself as the UI sends it back. */
const portTick = (k: string, v: unknown): string | undefined =>
  typeof v === "string" ? v : isObj(v) ? ((k === "hooks" ? v.path : v.id) as unknown as string | undefined) : undefined;

/**
 * Turns the owner's ticks into grants; undefined fields mean "all it asks for". A code when the body is bad or asks for more.
 * `msgIds`: the entries the approve's `messages` list names (#1601), the `messages` ticks when `ports` leaves that kind out.
 */
function pickGrants(m: PluginManifest, raw: unknown, msgIds?: readonly string[]): PluginGrants | string {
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
    if (!isObj(p) || Object.keys(p).some((k) => !PORT_KEYS.has(k))) return "bad_body";
    const ticks: Record<string, string[] | undefined> = {};
    for (const [k, v] of Object.entries(p)) {
      if (!Array.isArray(v) || v.length > 64) return "bad_body";
      const ids = v.map((x) => portTick(k, x));
      if (ids.some((x) => typeof x !== "string")) return "bad_body";
      ticks[k] = ids as string[];
    }
    if (ticks.messages === undefined && msgIds) ticks.messages = [...msgIds];
    const pick = <E extends { id?: string; path?: string }>(k: "signin" | "notify" | "hooks" | "messages" | "channels", entries: readonly E[] | undefined): E[] | string => {
      const ids = ticks[k];
      // A kind the body leaves out is not granted: the UI sends every kind it shows (§3).
      if (ids === undefined) return [];
      const key = (e: E) => (k === "hooks" ? e.path : e.id) as string;
      if (!sub(ids, (entries ?? []).map(key))) return "grant_not_requested";
      return (entries ?? []).filter((e) => ids.includes(key(e)));
    };
    const signin = pick("signin", m.ports.signin), notify = pick("notify", m.ports.notify), hooks = pick("hooks", m.ports.hooks);
    const messages = pick("messages", m.ports.messages), channels = pick("channels", m.ports.channels);
    for (const x of [signin, notify, hooks, messages, channels]) if (typeof x === "string") return x;
    ports = {
      ...((signin as unknown[]).length ? { signin: signin as never } : {}),
      ...((notify as unknown[]).length ? { notify: notify as never } : {}),
      ...((hooks as unknown[]).length ? { hooks: hooks as never } : {}),
      ...((messages as unknown[]).length ? { messages: messages as never } : {}),
      ...((channels as unknown[]).length ? { channels: channels as never } : {}),
    };
  }
  return { ports, net: [...new Set(net)], secrets: [...new Set(secrets)], people: [...new Set(people)] as PluginPeopleGrant[] };
}

type MsgPick = { id: string; target?: PluginTarget };
/** #1601 §3.1: the approve's `messages` list, `[{id, target: {conversationId, parentSeq?} | null, asMember?}]`; a code when it is bad. */
function parseMsgPicks(v: unknown): MsgPick[] | string {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 64) return "bad_body";
  const out: MsgPick[] = [];
  for (const x of v) {
    if (!isObj(x) || Object.keys(x).some((k) => !["id", "target", "asMember"].includes(k)) || typeof x.id !== "string") return "bad_body";
    if (out.some((o) => o.id === x.id)) return "bad_body";
    const t = parseTarget(x.target, x.asMember);
    if (typeof t === "string") return t;
    out.push({ id: x.id, ...(t ? { target: t } : {}) });
  }
  return out;
}
/** `{conversationId, parentSeq?}` (or null / absent for none) plus `asMember`, as a stored target. */
function parseTarget(t: unknown, asMember: unknown): PluginTarget | undefined | string {
  if (asMember !== undefined && typeof asMember !== "boolean") return "bad_body";
  if (t === undefined || t === null) return undefined;
  if (!isObj(t) || Object.keys(t).some((k) => k !== "conversationId" && k !== "parentSeq")) return "bad_body";
  if (typeof t.conversationId !== "string" || t.conversationId === "" || t.conversationId.length > 200) return "bad_body";
  if (t.parentSeq !== undefined && !(Number.isSafeInteger(t.parentSeq) && (t.parentSeq as number) > 0)) return "bad_body";
  return { conversationId: t.conversationId, ...(t.parentSeq !== undefined ? { parentSeq: t.parentSeq as number } : {}), asMember: asMember === true };
}

export function createPluginHost(o: {
  store: PluginStore; audit: AuditLog; notifier: Notifier; prefs: NotificationPrefs; now: () => Date;
  orcieKeys?: CheckOptions["orcieKeys"];
  hooks?: PluginHooks;
  /** The lookup (and own addresses) a URL slot's checks use (plugin-url-slot.ts); without it every URL slot value is `unreachable`. */
  urlSlot?: UrlSlotDeps;
}): PluginHost {
  const { store, notifier, prefs } = o;
  const hooks = o.hooks ?? {};
  const busy = new Set<string>();
  const audit = (kind: string, detail: string) => { o.audit.record({ kind, detail }, o.now()); };
  const fail = (status: number, code: string, extra?: { field?: string; range?: string; reason?: UrlSlotReason; count?: number }): PluginFailure => ({ ok: false, status, code, ...extra });
  const urlDeps: UrlSlotDeps = o.urlSlot ?? { resolve: async () => [] };
  const refuse = (id: string | undefined, status: number, code: string, extra?: { field?: string; range?: string }) => {
    audit("plugin.refused", `${id ?? "-"} ${code}`);
    return fail(status, code, extra);
  };
  const docker = () => hooks.docker?.() !== false;
  const settingsView = (id: string, decls: readonly PluginSetting[]): PluginSettingsView => {
    const s = hooks.installSettings?.(id);
    const choices: Record<string, string> = { ...s?.choices };
    for (const d of decls) if (d.type === "choice" && !Object.hasOwn(choices, d.id)) choices[d.id] = (d.options.find((x) => x.needs === undefined) ?? d.options[0]!).value;
    const have = new Set(store.secretNames(id));
    return { choices, audiences: { ...s?.audiences }, reach: s?.reach ?? "own",
      secrets: decls.flatMap((d) => d.type === "secret" && have.has(d.slot) ? [d.id] : []) };
  };

  /** A pending update that asks for more than the running version holds: it waits for the owner and doesn't expire (§3 "Not now"). */
  // #1601 §4.4 [automapal-orcie-be-3]: a new or changed tool holds it, too.
  const isHeld = (r: PluginRecord): boolean => !!(r.pending && r.current?.grants && (!grantsWithin(requestedGrants(r.pending.manifest), r.current.grants)
    || (() => { const c = toolChanges(r.current.manifest.tools, r.pending.manifest.tools); return c.added.length + c.changed.length > 0; })()
    // #1795 §14.1 [automapal-orcie-be-4]: a new, changed or dropped `oauth` (token URL or scopes) waits for the owner too.
    || JSON.stringify(r.current.manifest.oauth ?? null) !== JSON.stringify(r.pending.manifest.oauth ?? null)));
  /** Takes the pending upload off the record: the whole record when nothing was approved yet, else only its package. */
  const dropPending = (r: PluginRecord) => {
    if (!r.pending) return;
    if (!r.current) { store.remove(r.id); return; }
    if (r.pending.version !== r.current.version) store.dropPackage(r.id, r.pending.version);
    store.put({ ...r, pending: undefined });
  };
  /** Lazily, on each call: drops every upload past its 30 minutes (§8). */
  const expire = () => {
    const t = o.now().getTime();
    for (const r of store.list()) {
      if (!r.pending || isHeld(r) || busy.has(r.id) || t - Date.parse(r.pending.uploadedAt) < PLUGIN_PENDING_MS) continue;
      if (!r.current) {
        // #1592: a tombstone in the store, so a late approve is 410 "expired" (the page's "This upload expired" copy) rather than
        // 404 once the record is gone, also after a restart. The store prunes it after a week.
        store.markExpired(r.pending.pendingId, r.id, o.now());
      }
      dropPending(r);
      audit("plugin.expired", `${r.id} ${r.pending.version}`);
    }
  };
  const byPendingId = (pendingId: string) => (PENDING_ID.test(pendingId) ? store.list().find((r) => r.pending?.pendingId === pendingId) : undefined);

  const uploadView = (r: PluginRecord, p: PendingVersion): PluginUpload => {
    const want = requestedGrants(p.manifest), held = r.current?.grants;
    return {
      pendingId: p.pendingId, manifest: p.manifest, badge: p.badge,
      ...(r.current && held ? { update: { from: r.current.version, moreGrants: !grantsWithin(want, held), newGrants: grantsBeyond(want, held) } } : {}),
    };
  };
  const row = (r: PluginRecord): PluginRow => {
    const v: PluginVersion = r.current ?? r.pending!;
    const m = v.manifest;
    const st = r.current && r.enabled ? hooks.status?.(r.id) : undefined;
    const state: PluginState = !docker() ? "needsDocker" : !r.current ? "unapproved" : !r.enabled ? "off" : (st?.state ?? "starting");
    const grants = r.current?.grants ?? requestedGrants(m);
    const filled = new Set(store.secretNames(r.id));
    const slots = (m.secrets ?? []).filter((s) => grants.secrets.includes(s.name)).map((s): PluginSlotView => {
      const at = filled.has(s.name) ? store.secretSetAt(r.id, s.name) : undefined;
      const host = s.url === true ? r.current?.urlHosts?.[s.name] : undefined;
      return {
        name: s.name, label: s.label, hosts: s.hosts ?? [], ...(s.url === true ? { url: true as const } : {}), ...(host ? { urlHost: host } : {}),
        ...(s.key === "rs256" ? { key: "rs256" as const } : {}),
        set: filled.has(s.name), ...(at ? { setAt: at } : {}),
      };
    });
    return {
      id: r.id, name: m.name, version: v.version, author: m.author, badge: v.badge, state,
      ...(st?.restartTry !== undefined ? { restartTry: st.restartTry } : {}), ...(st?.exitCode !== undefined ? { exitCode: st.exitCode } : {}),
      signInOnly: hooks.signinOnly?.(r.id).length ?? 0, grants, slots,
      ...(r.pending && r.current?.grants && isHeld(r) ? { held: { version: r.pending.version, newGrants: grantsBeyond(requestedGrants(r.pending.manifest), r.current.grants) } } : {}),
      ...(r.pending ? { pendingId: r.pending.pendingId } : {}),
      ...targetsView(r),
      ...removesView(r),
    };
  };
  const removesView = (r: PluginRecord): Pick<PluginRow, "removes"> => {
    if (!r.current) return {};
    const tools = r.current.manifest.tools?.length ?? 0;
    const entries = r.current.grants?.ports.messages ?? [];
    if (tools === 0 && entries.length === 0) return {};
    const rooms = [...new Set([...(hooks.targets?.(r.id).values() ?? [])].map((t) => t.conversationId))]
      .flatMap((c) => { const t = hooks.roomTitle?.(c); return t ? [t] : []; });
    return { removes: { tools, agents: hooks.tickedAgents?.(r.id).length ?? 0, room: rooms.join(", ") } };
  };
  const targetsView = (r: PluginRecord): Pick<PluginRow, "targets"> => {
    const ids = (r.current?.grants?.ports.messages ?? []).map((e) => e.id);
    if (!ids.length || !hooks.targets) return {};
    const all = hooks.targets(r.id);
    return { targets: ids.flatMap((entry) => { const t = all.get(entry); return t ? [{ entry, ...t }] : []; }) };
  };
  const startArgs = (r: PluginRecord, v: PluginVersion): PluginStartArgs => ({
    id: r.id, installId: r.installId, version: v.version, digest: v.digest, manifest: v.manifest, grants: v.grants!,
    packagePath: store.packagePath(r.id, v.version),
    secretSlots: (v.manifest.secrets ?? []).filter((s) => v.grants!.secrets.includes(s.name)).map((s) => {
      const host = s.url === true ? v.urlHosts?.[s.name] : undefined;
      return { name: s.name, hosts: s.hosts ?? [], ...(host ? { urlHost: host } : {}), ...(s.key === "rs256" ? { key: true as const } : {}) };
    }),
  });
  /** Starts the approved version; on a throw takes back any channel it registered. */
  const start = async (r: PluginRecord, v: PluginVersion): Promise<boolean> => {
    try { await hooks.start?.(startArgs(r, v)); return true; } catch {
      for (const ch of notifyChannels(r.id, v.grants)) notifier.unregister(ch);
      await hooks.stop?.(r.id);
      return false;
    }
  };
  /** Stops the running version and takes its channels off the notifier (members' choices stay). */
  const stopRunning = async (r: PluginRecord) => {
    await hooks.stop?.(r.id);
    for (const ch of notifyChannels(r.id, r.current?.grants)) notifier.unregister(ch);
  };
  /**
   * Swaps a running plugin to `next`: stop the old, start the new, and on a failed start bring the old one back (§7 Update).
   * `undo` runs before the old version restarts, so it starts with the secrets it had (#6584 item 2).
   */
  const swap = async (r: PluginRecord, next: PluginVersion, undo: () => void): Promise<boolean> => {
    await stopRunning(r);
    if (await start(r, next)) return true;
    undo();
    if (!(await start(r, r.current!))) store.put({ ...r, enabled: false });
    return false;
  };
  /**
   * Stores an approve's secrets and drops the slots `g` no longer grants, before anything starts, so the new version
   * starts with its secrets. Returns an undo that puts back each changed slot's old value and set time.
   */
  const stageSecrets = (id: string, secrets: Record<string, string>, g: PluginGrants): (() => void) => {
    const names = new Set([...Object.keys(secrets), ...store.secretNames(id).filter((n) => !g.secrets.includes(n))]);
    const was = [...names].map((n) => ({ n, v: store.secret(id, n), at: store.secretSetAt(id, n) }));
    for (const [name, v] of Object.entries(secrets)) store.setSecret(id, name, v, o.now());
    for (const name of store.secretNames(id)) if (!g.secrets.includes(name)) store.dropSecret(id, name);
    if (names.size) hooks.secretChanged?.(id);
    return () => {
      for (const w of was) {
        if (w.v === undefined) store.dropSecret(id, w.n);
        else store.setSecret(id, w.n, w.v, w.at ? new Date(w.at) : o.now());
      }
    };
  };
  /** Runs `fn` with the id marked busy, so two owner tabs can't interleave a swap. */
  const exclusive = async <T>(id: string, fn: () => Promise<PluginResult<T>>): Promise<PluginResult<T>> => {
    if (busy.has(id)) return fail(409, "busy");
    busy.add(id);
    try { return await fn(); } finally { busy.delete(id); }
  };
  const check = (bytes: Uint8Array, signature: Uint8Array | undefined) =>
    checkPackage(bytes, { ...(signature ? { signature } : {}), ...(o.orcieKeys ? { orcieKeys: o.orcieKeys } : {}) });

  return {
    list: () => { expire(); return { docker: docker(), plugins: store.list().map(row) }; },

    upload: async (bytes, signature, via) => {
      expire();
      const c = check(bytes, signature);
      if (!c.ok) {
        audit("plugin.refused", `- ${c.code}`);
        return fail(c.code === "too_large" ? 413 : 400, uploadRefusal(c).code, uploadRefusal(c));
      }
      const m = c.manifest;
      if (!docker()) return refuse(m.id, 400, "needs_docker");
      return exclusive(m.id, async () => {
        const r = store.get(m.id);
        // The key pinned by the approved version (§8): an update must carry a signature by the same key.
        if (r?.current && r.authorKey && c.authorKey !== r.authorKey) {
          audit("plugin.refused", `${m.id} ${c.authorKey ? "author_key_changed" : "author_key_missing"}`);
          return fail(400, c.authorKey ? "author_changed" : "bad_signature");
        }
        if (r?.current && compareVersions(m.version, r.current.version) === 0) return refuse(m.id, 409, "same_version");
        // A newer upload replaces the one waiting, so only the latest pendingId approves (lead #6496).
        if (r?.pending && r.pending.version !== m.version && r.pending.version !== r.current?.version) store.dropPackage(m.id, r.pending.version);
        store.savePackage(m.id, m.version, bytes, signature);
        const pending: PendingVersion = {
          version: m.version, digest: c.digest, badge: c.badge, manifest: m,
          pendingId: randomBytes(16).toString("base64url"), uploadedAt: o.now().toISOString(), ...(via ? { source: "store" as const } : {}),
        };
        const keys = c.authorKey && !(r?.current && r.authorKey) ? { authorKey: c.authorKey } : {};
        const next: PluginRecord = r?.current
          ? { ...r, ...keys, pending }
          : { id: m.id, installId: r?.installId ?? randomBytes(16).toString("base64url"), ...keys, pending, enabled: false };
        store.put(next);
        const how = via ? ` ${via}` : "";
        if (r?.current) audit("plugin.updated", `${m.id} ${m.version} ${c.badge}${isHeld(next) ? " held" : ""}${how}`);
        else audit("plugin.installed", `${m.id} ${m.version} ${c.badge}${how}`);
        return { ok: true, status: r?.current ? 200 : 201, value: uploadView(next, pending) };
      });
    },

    getPending: (pendingId) => {
      expire();
      const r = byPendingId(pendingId);
      if (!r?.pending) return fail(410, "expired");
      return { ok: true, status: 200, value: uploadView(r, r.pending) };
    },

    cancel: async (pendingId) => {
      expire();
      const r = byPendingId(pendingId);
      if (!r?.pending) return { ok: true, status: 204, value: undefined };
      return exclusive(r.id, async () => {
        const now = store.get(r.id);
        if (now?.pending?.pendingId === pendingId) {
          dropPending(now);
          audit("plugin.cancelled", `${now.id} ${now.pending.version}`);
        }
        return { ok: true, status: 204, value: undefined };
      });
    },

    approve: async (id, body, by) => {
      expire();
      return exclusive(id, async () => {
        const r = store.get(id);
        if (!r) return isObj(body) && typeof body.pendingId === "string" && store.expiredId(body.pendingId, o.now()) === id ? fail(410, "expired") : fail(404, "not_found");
        if (!isObj(body) || Object.keys(body).some((k) => !APPROVE_KEYS.has(k)) || typeof body.pendingId !== "string") return fail(400, "bad_body");
        if (body.acceptUnsigned !== undefined && typeof body.acceptUnsigned !== "boolean") return fail(400, "bad_body");
        const p = r.pending;
        // The owner approves the upload they reviewed, not whatever was uploaded since (lead #6496).
        if (!p || p.pendingId !== body.pendingId) return fail(410, "expired");
        if (!docker()) return refuse(id, 409, "needs_docker");
        if (p.badge === "unsigned" && body.acceptUnsigned !== true) return fail(400, "unsigned_not_accepted");
        const picks = parseMsgPicks(body.messages);
        if (typeof picks === "string") return fail(400, picks);
        const g = pickGrants(p.manifest, body.grants, body.messages === undefined ? undefined : picks.map((x) => x.id));
        if (typeof g === "string") return fail(400, g);
        // #1662 §2 [automapal-orcie-be-3] (lead #472): a channel is ticked only with its hook; `field` names the hook left out.
        const tickedHooks = new Set((g.ports.hooks ?? []).map((h) => h.path));
        const orphan = (g.ports.channels ?? []).find((c) => c.hook !== undefined && !tickedHooks.has(c.hook));
        if (orphan) return fail(400, "bad_request", { field: orphan.hook! });
        // #1601 §3.1: the targets the new version posts to. Without a `messages` list an update keeps the old ones of entries still granted.
        const granted = g.ports.messages ?? [];
        const plan = new Map<string, PluginTarget | undefined>();
        for (const x of picks) {
          const e = granted.find((ge) => ge.id === x.id);
          if (!e) return fail(400, "grant_not_requested");
          if (x.target?.asMember && (!e.as.includes("member") || !g.people.includes("link"))) return fail(400, "grant_not_requested");
          if (x.target && hooks.targetOk?.(x.target.conversationId, x.target.parentSeq) !== true) return fail(400, "bad_target");
          plan.set(x.id, x.target);
        }
        const oldTargets = new Map(hooks.targets?.(id) ?? []);
        for (const [eid, t] of oldTargets) {
          if (plan.has(eid)) continue;
          const e = granted.find((ge) => ge.id === eid);
          // Kept only while the grant still covers it: the entry, and posting as a member if the target does.
          const keep = body.messages === undefined && e && (!t.asMember || (e.as.includes("member") && g.people.includes("link")));
          plan.set(eid, keep ? t : undefined);
        }
        const secrets = body.secrets ?? {};
        if (!isObj(secrets)) return fail(400, "bad_body");
        for (const [name, v] of Object.entries(secrets)) {
          if (!PLUGIN_SECRET_NAME.test(name) || typeof v !== "string" || v === "" || v.length > SECRET_VALUE_MAX) return fail(400, "bad_body");
          if (!g.secrets.includes(name)) return fail(400, "secret_not_granted");
          // #1795 §14.1 [automapal-orcie-be-4]: a key slot's value is `{clientId, privateKey, keyId?}` with an RSA 2048–4096 key.
          if (p.manifest.secrets?.find((x) => x.name === name)?.key === "rs256" && !parseKey(v)) return fail(400, "bad_key", { field: name });
        }
        // #6728: each granted URL slot given a value is checked before anything is staged; a bad one is refused with nothing granted.
        // Its host is the one approved. A granted URL slot with no value keeps the host approved before, if it had one.
        const urlHosts: Record<string, string> = {};
        for (const slot of p.manifest.secrets ?? []) {
          if (slot.url !== true || !g.secrets.includes(slot.name)) continue;
          if (Object.hasOwn(secrets, slot.name)) {
            const c = await checkUrlSlot(secrets[slot.name], urlDeps);
            if (!c.ok) return fail(400, "url_refused", { field: slot.name, reason: c.reason });
            urlHosts[slot.name] = c.host;
          } else {
            const was = r.current?.urlHosts?.[slot.name];
            if (was) urlHosts[slot.name] = was;
          }
        }
        const next: PluginVersion = {
          version: p.version, digest: p.digest, badge: p.badge, manifest: p.manifest, grants: g, ...(Object.keys(urlHosts).length ? { urlHosts } : {}),
        };
        // Secrets go in before the swap so the new version starts with them; a failed start puts the old ones back (#6584 item 2).
        const undoSecrets = stageSecrets(id, secrets as Record<string, string>, g);
        for (const [eid, t] of plan) hooks.setTarget?.(id, eid, t);
        const undo = () => {
          undoSecrets();
          for (const eid of plan.keys()) hooks.setTarget?.(id, eid, oldTargets.get(eid));
        };
        if (r.current && r.enabled && !(await swap(r, next, undo))) return refuse(id, 502, "start_failed");
        for (const name of Object.keys(secrets)) audit("plugin.secret.set", `${id} ${name}`);
        const first = !r.current;
        // #1538: the record's `source` follows the version approved, so a file upload over a store install stops auto-updates.
        const { source: _was, ...rest } = r;
        let done: PluginRecord = { ...rest, current: next, pending: undefined, ...(p.source ? { source: p.source } : {}) };
        store.put(done);
        if (r.current) {
          // #1601 §4.4 [automapal-orcie-be-3]: a dropped tool loses its ticks; a changed one keeps them, held at write.
          const tools = next.manifest.tools ?? [];
          hooks.toolsChanged?.(id, tools.map((t) => t.name), toolChanges(r.current.manifest.tools, tools).changed);
        }
        audit("plugin.approved", grantsLine(id, next.version, g, urlHosts) + messagesLine(granted.map((e) => e.id), hooks.targets?.(id)));
        // A first install is "Approve and turn on" (§3); a failed start keeps the approval and leaves it off.
        if (first) {
          if (!(await start(done, next))) return refuse(id, 502, "start_failed");
          done = { ...done, enabled: true };
          store.put(done);
          audit("plugin.enabled", `${id} by ${by}`);
        }
        return { ok: true, status: 200, value: row(done) };
      });
    },

    enable: (id, by) => exclusive(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (!r.current) return fail(409, "not_approved");
      if (!docker()) return refuse(id, 409, "needs_docker");
      // Enable on a failing plugin is **Start again** (§2): stop what is left and start, which clears the crash count.
      const failing = r.enabled && hooks.status?.(id)?.state === "failing";
      if (r.enabled && !failing) return { ok: true, status: 200, value: row(r) };
      if (failing) await stopRunning(r);
      if (!(await start(r, r.current))) {
        if (r.enabled) store.put({ ...r, enabled: false });
        return refuse(id, 502, "start_failed");
      }
      const on = { ...r, enabled: true };
      store.put(on);
      audit("plugin.enabled", `${id} by ${by}`);
      return { ok: true, status: 200, value: row(on) };
    }),

    disable: (id, by) => exclusive(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (!r.enabled) return { ok: true, status: 200, value: row(r) };
      await stopRunning(r);
      hooks.revokeSessions?.(id);
      hooks.denyApprovals?.(id);
      const off = { ...r, enabled: false };
      store.put(off);
      audit("plugin.disabled", `${id} by ${by}`);
      return { ok: true, status: 200, value: row(off) };
    }),

    remove: (id) => exclusive(id, async () => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (r.enabled) { await hooks.stop?.(id); hooks.revokeSessions?.(id); } // the channels go just below
      // Every channel id either version could have registered, so a later install of the same id starts off for everyone (§7).
      const channels = new Set([r.current, r.pending].flatMap((v) => (v ? (v.manifest.ports.notify ?? []).map((e) => pluginChannelId(id, e.id)) : [])));
      for (const ch of channels) { notifier.unregister(ch); prefs.forgetChannel(ch); }
      const targets = hooks.targets?.(id).size ?? 0;
      // #1601 §5 [automapal-orcie-be-4]: no agent keeps a tick for its tools, so nothing lists them after Remove or a reinstall.
      hooks.denyApprovals?.(id);
      const ticks = hooks.dropTicks?.(id).length ?? 0;
      await hooks.remove?.({ id, installId: r.installId });
      store.remove(id);
      const v = (r.current ?? r.pending)!;
      audit("plugin.removed", `${id} ${v.version} ${v.badge} ticks ${ticks} targets ${targets}`);
      return { ok: true, status: 204, value: undefined };
    }),

    setTarget: (id, entryId, body, by) => exclusive(id, async () => {
      const r = store.get(id);
      const e = r?.current?.grants?.ports.messages?.find((x) => x.id === entryId);
      if (!r || !e) return fail(404, "not_found");
      if (!isObj(body) || Object.keys(body).some((k) => k !== "target" && k !== "asMember") || !Object.hasOwn(body, "target")) return fail(400, "bad_body");
      const t = parseTarget(body.target, body.asMember);
      if (typeof t === "string") return fail(400, t);
      if (t?.asMember && (!e.as.includes("member") || !r.current!.grants!.people.includes("link"))) return fail(400, "grant_not_requested");
      if (t && hooks.targetOk?.(t.conversationId, t.parentSeq) !== true) return fail(400, "bad_target");
      if (!hooks.setTarget) return fail(400, "bad_target");
      hooks.setTarget(id, entryId, t);
      audit("plugin.target", `${id} ${entryId} ${t?.conversationId ?? "none"} by ${by}`);
      return { ok: true, status: 200, value: row(r) };
    }),

    setSecret: async (id, name, body) => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (!r.current?.grants?.secrets.includes(name)) return fail(404, "not_found");
      const value = isObj(body) && Object.keys(body).length === 1 ? body.value : undefined;
      if (typeof value !== "string" || value === "" || value.length > SECRET_VALUE_MAX) return fail(400, "bad_body");
      if (r.current.manifest.secrets?.find((x) => x.name === name)?.key === "rs256" && !parseKey(value)) return fail(400, "bad_key", { field: name });
      const plan = await planSecretsPut({ slots: r.current.manifest.secrets ?? [], approved: r.current.urlHosts ?? {}, values: { [name]: value } }, urlDeps);
      if (plan.kind === "refused") return fail(400, "url_refused", { field: plan.name, reason: plan.reason });
      if (plan.kind === "held") {
        // Nothing from this request is saved: the new host needs the owner's approval first (plugin-url-slot.ts). Host only, never the URL.
        for (const h of plan.hosts) audit("plugin.secret.held", `${id} ${h.name} ${h.host}`);
        return { ok: true, status: plan.status, value: { held: true } };
      }
      const at = o.now();
      store.setSecret(id, name, value, at);
      hooks.secretChanged?.(id);
      audit("plugin.secret.set", `${id} ${name}`);
      return { ok: true, status: 200, value: { name, set: true, setAt: at.toISOString() } };
    },

    clearSecret: (id, name) => {
      const r = store.get(id);
      if (!r) return fail(404, "not_found");
      if (!PLUGIN_SECRET_NAME.test(name)) return fail(404, "not_found");
      if (store.secretNames(id).includes(name)) { store.dropSecret(id, name); hooks.secretChanged?.(id); audit("plugin.secret.cleared", `${id} ${name}`); }
      return { ok: true, status: 200, value: { name, set: false } };
    },

    getSettings: (id) => {
      const r = store.get(id);
      const decls = r?.current?.manifest.settings;
      if (!r?.current || !decls?.length) return fail(404, "not_found");
      return { ok: true, status: 200, value: settingsView(id, decls) };
    },

    saveSettings: (id, body, by) => exclusive<PluginSettingsView | { held: true }>(id, async () => {
      const r = store.get(id);
      const decls = r?.current?.manifest.settings;
      if (!r?.current || !decls?.length) return fail(404, "not_found");
      if (!hooks.installSettings || !hooks.setInstallSettings) return fail(503, "unavailable");
      if (!isObj(body) || Object.keys(body).some((k) => k !== "values" && k !== "confirm") || !isObj(body.values)
        || (body.confirm !== undefined && body.confirm !== true)) return fail(400, "bad_body");
      const values = body.values;
      for (const [k, v] of Object.entries(values)) {
        if (!decls.some((d) => d.id === k) || typeof v !== "string" || v.length > SECRET_VALUE_MAX) return fail(400, "bad_body", { field: k });
      }
      const choices: Record<string, string> = {}, audiences: Record<string, string> = {}, secrets: Record<string, string> = {};
      let reach: ChannelReach = "own";
      const have = new Set(store.secretNames(id));
      for (const d of decls) {
        const v = values[d.id] as string | undefined;
        if (d.type === "choice") {
          const opt = d.options.find((x) => x.value === v);
          if (v === undefined) return fail(400, "missing", { field: d.id });
          if (!opt) return fail(400, "bad_body", { field: d.id });
          if (opt.needs === "cloud" && hooks.registered?.() !== true) return fail(409, "not_registered", { field: d.id });
          if (opt.needs === "cloud") reach = "cloud";
          choices[d.id] = v;
          continue;
        }
        // The SDK checks that `when` names earlier choices only, so `choices` already holds them.
        if (d.when && !Object.entries(d.when).every(([c, x]) => choices[c] === x)) continue;
        if (d.type === "audience") {
          if (v === undefined || v === "") return fail(400, "missing", { field: d.id });
          if (v.length > 255 || !/^[\x20-\x7e]+$/.test(v)) return fail(400, "bad_body", { field: d.id });
          audiences[d.id] = v;
          continue;
        }
        // #9412 [automapal-orcie-be]: an ungranted slot may be left out; only a value for it is refused.
        if (!r.current.grants?.secrets.includes(d.slot)) { if (v === undefined || v === "") continue; return fail(400, "bad_body", { field: d.id }); }
        if (v === undefined || v === "") { if (have.has(d.slot)) continue; return fail(400, "missing", { field: d.id }); }
        if (r.current.manifest.secrets?.find((x) => x.name === d.slot)?.key === "rs256" && !parseKey(v)) return fail(400, "bad_key", { field: d.id });
        secrets[d.slot] = v;
      }
      const prev = hooks.installSettings(id)?.reach ?? "own";
      const strand = prev !== reach ? hooks.reachBindings?.(id, prev) ?? [] : [];
      if (strand.length && body.confirm !== true) return fail(409, "confirm_needed", { count: strand.length });
      if (Object.keys(secrets).length) {
        const plan = await planSecretsPut({ slots: r.current.manifest.secrets ?? [], approved: r.current.urlHosts ?? {}, values: secrets }, urlDeps);
        if (plan.kind === "refused") return fail(400, "url_refused", { field: plan.name, reason: plan.reason });
        if (plan.kind === "held") {
          for (const h of plan.hosts) audit("plugin.secret.held", `${id} ${h.name} ${h.host}`);
          return { ok: true, status: plan.status, value: { held: true } };
        }
      }
      const at = o.now();
      for (const [slot, v] of Object.entries(secrets)) { store.setSecret(id, slot, v, at); audit("plugin.secret.set", `${id} ${slot}`); }
      if (Object.keys(secrets).length) hooks.secretChanged?.(id);
      hooks.setInstallSettings(id, { choices, audiences, reach });
      if (strand.length) await hooks.revokeBindings?.(id, strand, by);
      // Choice values are the manifest's own words; audience values and secrets stay out of the line.
      const picked = Object.entries(choices).map(([k, v]) => `${k}=${v}`).join(" ");
      audit("plugin.settings", `${id} ${picked}${picked ? " " : ""}reach ${reach}${strand.length ? ` revoked ${strand.length}` : ""} by ${by}`);
      return { ok: true, status: 200, value: { ...settingsView(id, decls), ...(strand.length ? { revoked: strand.length } : {}) } };
    }),

    audit: (id) => {
      // §7: a plugin.* line's detail is "<id>" or "<id> …"; a notice line (notify.*) names the namespaced channel "<id>--<port> …".
      // Scan each kind back a bounded number of pages, then merge newest first.
      const scan = (kind: string, mine: (detail: string) => boolean) => {
        const out: Array<{ seq: number; at: string; kind: string; detail: string }> = [];
        let before: number | undefined;
        for (let pages = 0; pages < 20 && out.length < PLUGIN_AUDIT_LINES; pages++) {
          const page = o.audit.page({ limit: 200, kind, ...(before !== undefined ? { before } : {}) });
          for (const e of page) if (mine(e.detail) && out.length < PLUGIN_AUDIT_LINES) out.push({ seq: e.id, at: e.at, kind: e.kind, detail: e.detail });
          if (page.length < 200) break;
          before = page[page.length - 1]!.id;
        }
        return out;
      };
      const merged = [
        ...scan("plugin.", (d) => d === id || d.startsWith(`${id} `) || d.startsWith(`${id}.`)),
        ...scan("notify.", (d) => d.startsWith(`${id}--`)),
      ].sort((a, b) => b.seq - a.seq).slice(0, PLUGIN_AUDIT_LINES);
      return { lines: merged.map(({ at, kind, detail }) => ({ at, kind, detail })) };
    },
  };
}
