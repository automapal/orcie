// #1794 slice 3 [automapal-orcie-be]: files from the bound room to the group, and the revoke cut (docs/design/d1794-channel-files.md
// §6, §7, §8).
//
//   - `check` runs the §6.1 list at every send attempt, not when the reply is queued: the binding's Files to the group and the
//     manifest's `files.out`, the bound agent's own post, the bound room and that post only, ready, under the cap, a let-in type,
//     a `text/plain` file free of secrets, and the rate (20 files an hour, 200 MB a day per binding). No file leaves a tainted turn.
//   - `issue` makes one random `fileRef` per file for a reply; `open` gives a `fetch` the bytes only for the binding that reply is
//     running for, only while that binding is on, and only until the reply ends (`release`). Anything else is `file_scope`.
//   - `track` registers a running transfer, download or upload. `cut` (revoke, plugin remove) aborts them all at once, which is
//     well inside the 5 s of §7, makes every ref of the binding invalid and deletes `<quarantine>/<bindingId>`.
//
// Core names no plugin and no vendor here: everything is by binding id, file id and the contract's limits.
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  PLUGIN_CHANNEL_FILE_LIMITS as FL, channelFileMediaType, channelFileTypeClass,
  type PluginChannelFileOutCode, type PluginChannelReplyFile, type PluginFetchFileError,
} from "@orcie/contract";
import type { ChannelBindingRow, StoredFile } from "../ports.js";

/** A binding's file settings (slice 2's columns, lead ruling #632): Files from the group, Files to the group, the cap, let-in types. */
export interface ChannelFilesView { readonly in: boolean; readonly out: boolean; readonly maxBytes: number; readonly letIn: readonly string[] }

/** Server-side only: a tainted (guest) turn's post carries no file (§6.1, v1). Not a plugin-facing code. */
export type ChannelFileOutRefusal = PluginChannelFileOutCode | "tainted";

export interface ChannelFilesOutDeps {
  /** The binding's file settings, or undefined while it has none (files off). */
  readonly settings: (b: ChannelBindingRow) => ChannelFilesView | undefined;
  /** The approved manifest entry's `files.out` for this channel. */
  readonly manifestOut: (pluginId: string, channelId: string) => boolean;
  /** The channel's manifest `files.maxBytes`, when the entry has `files`. */
  readonly manifestMaxBytes?: (pluginId: string, channelId: string) => number | undefined;
  readonly file: (id: string) => StoredFile | undefined;
  /** The stored bytes, or undefined when nothing is stored. */
  readonly read: (id: string) => Buffer | undefined;
  /** platformSecretCheck, for the bound agent. */
  readonly holdsSecret: (agentId: string, text: string) => boolean;
  /** Read again for every `open` and `track`: revoke wins. */
  readonly on: (pluginId: string, bindingId: string) => boolean;
  readonly now: () => number;
  /** `<data>/quarantine`; `cut` deletes `<this>/<bindingId>`. */
  readonly quarantineDir?: string;
  /** For tests. */
  readonly random?: () => string;
}

export interface ChannelFilePost { readonly conversationId: string; readonly seq: number; readonly agentId: string; readonly tainted: boolean; readonly fileIds: readonly string[] }
export interface ChannelFileOk { readonly fileId: string; readonly name: string; readonly size: number; readonly contentType: string; readonly cap: number }
export interface ChannelFileCheck { readonly send: readonly ChannelFileOk[]; readonly refused: ReadonlyArray<{ readonly fileId: string; readonly bytes: number; readonly code: ChannelFileOutRefusal }> }

/** What a `fetch` gets for a good ref: the bytes, the cap and the transfer's cut signal. Call `done` when the upload ends. */
export interface ChannelFileOpen { readonly fileId: string; readonly bytes: Buffer; readonly contentType: string; readonly signal: AbortSignal; done(): void }

export interface ChannelFilesOut {
  check(b: ChannelBindingRow, post: ChannelFilePost): ChannelFileCheck;
  /** Counts the files against the rate, once per reply (`replyKey`), and gives each a ref for this reply. */
  issue(b: ChannelBindingRow, replyKey: string, files: readonly ChannelFileOk[]): PluginChannelReplyFile[];
  /** A `fetch`'s `bodyFile` or multipart file: `scope` is the binding the plugin is working for now. */
  open(pluginId: string, scope: { readonly bindingId: string } | undefined, fileRef: string): ChannelFileOpen | { readonly error: PluginFetchFileError };
  /** The reply ended (sent, failed or dropped): its refs stop working. */
  release(bindingId: string, replyKey: string): void;
  /** A transfer starts (slice 2's download, or an upload): refused `revoked` when the binding isn't on now. */
  track(pluginId: string, bindingId: string, kind: "download" | "upload"): { readonly signal: AbortSignal; done(): void } | { readonly error: "revoked" };
  /** §7 revoke or remove: every transfer of the binding stopped, its refs invalid, its quarantine deleted. */
  cut(bindingId: string): void;
  /** Running transfers (tests and the status page). */
  running(bindingId?: string): number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** §6.2: the file store's cap is 25 MB; the binding's cap and the manifest's `files.maxBytes` may be lower. */
const HARD_CAP = FL.maxBytes;

interface Ref { readonly pluginId: string; readonly bindingId: string; readonly replyKey: string; readonly file: ChannelFileOk }
interface Transfer { readonly kind: "download" | "upload"; readonly ac: AbortController }

export function createChannelFilesOut(d: ChannelFilesOutDeps): ChannelFilesOut {
  const random = d.random ?? (() => randomBytes(18).toString("base64url"));
  const refs = new Map<string, Ref>(); // fileRef → its reply
  const sent = new Map<string, Array<{ at: number; bytes: number }>>(); // bindingId → files counted against the rate
  const counted = new Set<string>(); // `${bindingId}\0${replyKey}\0${fileId}`: a retry isn't counted twice
  const transfers = new Map<string, Set<Transfer>>();

  const capOf = (b: ChannelBindingRow, v: ChannelFilesView): number =>
    Math.min(HARD_CAP, v.maxBytes > 0 ? v.maxBytes : FL.bindingBytesDefault, d.manifestMaxBytes?.(b.pluginId, b.channelId) ?? HARD_CAP);
  const window = (bindingId: string) => {
    const t = d.now();
    const v = (sent.get(bindingId) ?? []).filter((x) => x.at > t - DAY);
    if (v.length === 0) sent.delete(bindingId); else sent.set(bindingId, v);
    return { hour: v.filter((x) => x.at > t - HOUR).length, day: v.reduce((n, x) => n + x.bytes, 0) };
  };

  const track: ChannelFilesOut["track"] = (pluginId, bindingId, kind) => {
    if (!d.on(pluginId, bindingId)) return { error: "revoked" };
    const x: Transfer = { kind, ac: new AbortController() };
    const s = transfers.get(bindingId) ?? new Set<Transfer>();
    s.add(x); transfers.set(bindingId, s);
    let open = true;
    return {
      signal: x.ac.signal,
      done: () => { if (!open) return; open = false; const v = transfers.get(bindingId); v?.delete(x); if (v && v.size === 0) transfers.delete(bindingId); },
    };
  };

  return {
    check(b, post) {
      const refused: Array<{ fileId: string; bytes: number; code: ChannelFileOutRefusal }> = [];
      const send: ChannelFileOk[] = [];
      const ids = [...new Set(post.fileIds)].slice(0, FL.filesPerMessage);
      if (ids.length === 0) return { send, refused };
      const sizeOf = (id: string) => d.file(id)?.size ?? 0;
      // 1. The binding is on, Files to the group is on, and the manifest entry has `files.out`.
      const v = b.state === "on" ? d.settings(b) : undefined;
      if (post.tainted) return { send, refused: ids.map((id) => ({ fileId: id, bytes: sizeOf(id), code: "tainted" as const })) };
      if (!v || !v.out || !d.manifestOut(b.pluginId, b.channelId)) return { send, refused: ids.map((id) => ({ fileId: id, bytes: sizeOf(id), code: "files_off" as const })) };
      const cap = capOf(b, v);
      const rate = window(b.bindingId);
      let hour = rate.hour, day = rate.day;
      for (const id of ids) {
        const f = d.file(id);
        // 2, 3. The bound agent's post in the bound room, and this post only (core's own rows; the plugin never names a file).
        if (!f || f.conversationId !== b.conversationId || f.messageSeq !== post.seq || post.conversationId !== b.conversationId || post.agentId !== b.agentId) {
          refused.push({ fileId: id, bytes: f?.size ?? 0, code: "not_bound_room" }); continue;
        }
        // 4. Ready, under the cap, a let-in type.
        if (f.state !== undefined) { refused.push({ fileId: id, bytes: f.size, code: "not_ready" }); continue; }
        if (f.size > cap) { refused.push({ fileId: id, bytes: f.size, code: "too_large" }); continue; }
        if (channelFileTypeClass(f.contentType, v.letIn) !== "in") { refused.push({ fileId: id, bytes: f.size, code: "bad_type" }); continue; }
        // 5. Text is checked for secrets, as share_file does (utf8 and latin1, so a byte-level copy is caught too).
        if (channelFileMediaType(f.contentType) === "text/plain") {
          const bytes = d.read(id);
          if (!bytes) { refused.push({ fileId: id, bytes: f.size, code: "not_ready" }); continue; }
          if (d.holdsSecret(b.agentId, bytes.toString("utf8")) || d.holdsSecret(b.agentId, bytes.toString("latin1"))) {
            refused.push({ fileId: id, bytes: f.size, code: "holds_secret" }); continue;
          }
        }
        // 6. The rate, counting what this reply already took on an earlier attempt only once.
        const already = counted.has(`${b.bindingId}\u0000${post.seq}\u0000${id}`);
        if (!already && (hour + 1 > FL.outFilesPerHour || day + f.size > FL.outBytesPerDay)) { refused.push({ fileId: id, bytes: f.size, code: "limited" }); continue; }
        if (!already) { hour++; day += f.size; }
        send.push({ fileId: id, name: f.name, size: f.size, contentType: f.contentType, cap });
      }
      return { send, refused };
    },

    issue(b, replyKey, files) {
      const t = d.now();
      for (const [r, x] of refs) if (x.bindingId === b.bindingId && x.replyKey === replyKey) refs.delete(r); // a retry gets new refs
      return files.map((f) => {
        const k = `${b.bindingId}\u0000${replyKey}\u0000${f.fileId}`;
        if (!counted.has(k)) {
          counted.add(k);
          sent.set(b.bindingId, [...(sent.get(b.bindingId) ?? []), { at: t, bytes: f.size }]);
        }
        const fileRef = random();
        refs.set(fileRef, { pluginId: b.pluginId, bindingId: b.bindingId, replyKey, file: f });
        return { fileRef, name: f.name, size: f.size, contentType: f.contentType };
      });
    },

    open(pluginId, scope, fileRef) {
      const r = typeof fileRef === "string" ? refs.get(fileRef) : undefined;
      if (!r || r.pluginId !== pluginId || !scope || scope.bindingId !== r.bindingId) return { error: "file_scope" };
      if (!d.on(pluginId, r.bindingId)) return { error: "revoked" };
      const bytes = d.read(r.file.fileId);
      if (!bytes) return { error: "file_scope" };
      if (bytes.byteLength > r.file.cap) return { error: "too_large" };
      const t = track(pluginId, r.bindingId, "upload");
      if ("error" in t) return t;
      return { fileId: r.file.fileId, bytes, contentType: r.file.contentType, signal: t.signal, done: t.done };
    },

    release(bindingId, replyKey) {
      for (const [k, x] of refs) if (x.bindingId === bindingId && x.replyKey === replyKey) refs.delete(k);
      for (const k of [...counted]) if (k.startsWith(`${bindingId}\u0000${replyKey}\u0000`)) counted.delete(k);
    },

    track,

    cut(bindingId) {
      const s = transfers.get(bindingId);
      transfers.delete(bindingId);
      for (const x of s ?? []) x.ac.abort(new Error("revoked"));
      for (const [k, x] of refs) if (x.bindingId === bindingId) refs.delete(k);
      for (const k of [...counted]) if (k.startsWith(`${bindingId}\u0000`)) counted.delete(k);
      sent.delete(bindingId);
      // §7: the quarantine goes at once. The id is core's own (`[A-Za-z0-9_-]`), never a path the plugin chose.
      if (d.quarantineDir && /^[A-Za-z0-9_-]+$/.test(bindingId)) {
        try { rmSync(join(d.quarantineDir, bindingId), { recursive: true, force: true }); } catch { /* a later sweep removes it */ }
      }
    },

    running(bindingId) {
      if (bindingId !== undefined) return transfers.get(bindingId)?.size ?? 0;
      let n = 0; for (const s of transfers.values()) n += s.size; return n;
    },
  };
}
