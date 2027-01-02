// #1794 slice 2 [automapal-orcie-be-4]: files from the group into the bound room (docs/design/d1794-channel-files.md §3, §4, §5, §8).
//
//   - `accept` takes a new line's `files[]` (never a duplicate's: deliver dedupes first) and runs the §4.2 checks that need no
//     bytes: Files from the group, the daily quota, the claimed size against the cap, and `busy` past 20 pending per binding.
//     Each file is fetched once per (binding, message key, file key); at most 4 downloads run per install.
//   - A download is `channel.file_get {bindingRef, key, saveRef}`: the saveRef is one-use, lives 2 min and fills only its own
//     binding's `<quarantine>/<bindingId>/<random>` (mode 600). An error, or nothing saved in 2 min, is retried once after 30 s with
//     a new ref, then `failed`.
//   - When the bytes are saved: size_mismatch, then the type read from the bytes and its class. A let-in file is stored (tainted)
//     with its extension fixed to its type and its quarantine copy deleted; a held one stays in quarantine 7 days for the owner
//     (`letIn`, `remove`); a blocked one is deleted.
//   - Q170 (#84) [automapal-orcie-be-2]: the 1 GB check at accept counts files not stored yet (scanning or held), and it runs again
//     on the real size just before a file is stored, with the instance upload budget (`budget`); no room then is `quota`.
//   - `waitFor` is the §5 turn wait (up to 60 s); a file still scanning after it is noted "still being checked".
//
// No route or tool reads a quarantine path: only this file, channel-files-out.ts (the revoke cut) and the host wiring name it.
// Core names no plugin and no vendor here: everything is by binding id, file key and the contract's limits.
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import {
  PLUGIN_CHANNEL_FILE_LIMITS as FL, channelFileTypeClass, channelFileMediaType,
  type ChannelHeldFile, type PluginChannelDeliverFile, type PluginChannelFileInCode,
} from "@orcie/contract";
import type { ChannelBindingRow } from "../ports.js";
import type { PluginFetchSaveSlot } from "../adapters/plugin-fetch.js";
import { cleanFileName, detectType } from "./files.js";

export interface ChannelFilesInSettings { readonly in: boolean; readonly maxBytes: number; readonly letIn: readonly string[] }

export interface ChannelFilesInDeps {
  /** The binding's file settings, or undefined while it has none (files off). */
  readonly settings: (b: ChannelBindingRow) => ChannelFilesInSettings | undefined;
  /** The approved manifest entry's `files.in` for this channel. */
  readonly manifestIn: (pluginId: string, channelId: string) => boolean;
  readonly manifestMaxBytes?: (pluginId: string, channelId: string) => number | undefined;
  /** The plugin's opaque handle for the binding, as on `channel.deliver`. */
  readonly bindingRef: (b: ChannelBindingRow) => string;
  /** Calls the plugin's `channel.file_get`; resolves with its answer. */
  readonly fileGet: (pluginId: string, params: { bindingRef: string; key: string; saveRef: string; mode?: "cloud" }) => Promise<unknown>;
  /** Q165 [automapal-orcie-be-3]: true for a shared-mode binding; its `channel.file_get` then says `mode: "cloud"` (the file comes by `cloud.call`). */
  readonly shared?: (pluginId: string, b: ChannelBindingRow) => boolean;
  /** Stores a let-in file on the posted line (always tainted: a guest sent it); returns the file id. */
  readonly store: (f: { binding: ChannelBindingRow; seq: number; name: string; contentType: string; bytes: Buffer }) => string;
  /** Read again at every save: revoke wins. */
  readonly on: (pluginId: string, bindingId: string) => boolean;
  readonly audit: (kind: string, detail: string) => void;
  readonly now: () => number;
  /** `<data>/quarantine`. */
  readonly quarantineDir: string;
  /** Bytes of channel files stored now, for the 1 GB cap (§4.2 step 2). */
  readonly storedBytes?: () => number;
  /** Q170 (#84) [automapal-orcie-be-2]: a claim on the instance's upload budget (files.ts uploadBudget().start), taken for a
   *  file's bytes just before it is stored and given back once it is, so uploads still in progress count. */
  readonly budget?: () => { take(n: number): boolean; release(): void };
  /** For tests. */
  readonly random?: () => string;
}

export type ChannelFileInState = "scanning" | "held" | "blocked" | "failed" | "ready" | "deleted";

/** What the owner and the turn see; never the plugin's key or the quarantine path. */
export interface ChannelFileInRow {
  readonly id: string;
  readonly bindingId: string;
  readonly pluginId: string;
  readonly conversationId: string;
  /** The guest's shown name on the line (untrusted vendor text). */
  readonly senderLabel: string;
  readonly seq: number;
  readonly name: string;
  readonly size: number;
  readonly contentType: string;
  readonly state: ChannelFileInState;
  readonly code?: PluginChannelFileInCode;
  readonly fileId?: string;
  readonly tainted: true;
  readonly at: number;
}

export interface ChannelFilesIn {
  accept(b: ChannelBindingRow, messageKey: string, files: readonly PluginChannelDeliverFile[], posted: { seq: number; senderLabel?: string }): ChannelFileInRow[];
  /** For pluginFetcher's `saveSlot`. */
  saveSlot(pluginId: string, ref: string): PluginFetchSaveSlot | "save_used" | "revoked";
  /** §4.3: the owner lets a held file in. Q170: when it doesn't fit the store now, it stays held and its row is returned as is. */
  letIn(bindingId: string, id: string, who: string): ChannelFileInRow | undefined;
  /** §4.3: the owner deletes a held file. */
  remove(bindingId: string, id: string, who: string): ChannelFileInRow | undefined;
  /** §4.3: held files older than 7 days become `blocked (expired)`. */
  sweep(): number;
  /** §7: the binding is revoked: running and held files fail `revoked`, every ref dies, the folder goes. */
  revoke(bindingId: string): void;
  /** §5: resolves when every row has settled, or after `ms` with what is known then. */
  waitFor(ids: readonly string[], ms?: number): Promise<ChannelFileInRow[]>;
  rows(bindingId: string): ChannelFileInRow[];
}

/** §4.3 GET …/held-files: a binding's held rows, oldest first, as the held files list shows them. */
export const heldFiles = (rows: readonly ChannelFileInRow[]): ChannelHeldFile[] =>
  rows.filter((r) => r.state === "held").sort((a, b) => a.at - b.at).map((r) => ({
    id: r.id, bindingId: r.bindingId, conversationId: r.conversationId, seq: r.seq, name: r.name, contentType: r.contentType,
    size: r.size, senderLabel: r.senderLabel, heldAt: new Date(r.at).toISOString(), expiresAt: new Date(r.at + FL.heldMs).toISOString(),
  }));

export type HeldRelease =
  | { readonly ok: true; readonly attachment: ChannelFileInRow }
  | { readonly ok: false; readonly status: 404 | 409 | 507; readonly code: "not_found" | "not_held" | "disk_quota" };
/** §4.3 let in / delete a held file: an unknown file or another binding's is 404, one that isn't `held` (any more) 409 `not_held`,
 *  and one that doesn't fit the store now 507 `disk_quota` (Q170; it stays held). */
export function releaseHeld(f: ChannelFilesIn, bindingId: string, id: string, how: "let_in" | "delete", who: string): HeldRelease {
  const r = f.rows(bindingId).find((x) => x.id === id);
  if (!r) return { ok: false, status: 404, code: "not_found" };
  if (r.state !== "held") return { ok: false, status: 409, code: "not_held" };
  const out = how === "let_in" ? f.letIn(bindingId, id, who) : f.remove(bindingId, id, who);
  // Still held but not released: its quarantine file was gone. It can't be let in, so it reads as not held.
  if (!out) return { ok: false, status: 409, code: "not_held" };
  // Q170 [automapal-orcie-be-2]: still held because the store is full: 507 disk_quota, as a refused upload.
  return out.state === "held" ? { ok: false, status: 507, code: "disk_quota" } : { ok: true, attachment: out };
}

/** §5: what the turn says for a guest file that isn't in it: one the wait ran out on, or one held for the owner (its bytes never are). */
export const turnNote = (r: ChannelFileInRow): "still being checked" | "waiting for the owner" | undefined =>
  (r.state === "scanning" ? "still being checked" : r.state === "held" ? "waiting for the owner" : undefined);

/** §5: a guest's text/plain file's text for the turn's quote (turns.ts guestQuote), cut at 32 KB on a character boundary. */
export function guestTextQuote(buf: Uint8Array): { text: string; cut: boolean } {
  const cut = buf.length > FL.textQuoteBytes;
  let text = new TextDecoder("utf-8").decode(cut ? buf.subarray(0, FL.textQuoteBytes) : buf);
  if (cut) text = text.replace(/\uFFFD+$/, "");
  return { text, cut };
}

/**
 * §5 [automapal-orcie-be-4]: what a guest line's turn gets for its files beyond the attached ones: the files not in it (scanning,
 * held) by name, and the text of its ready `text/plain` files. `read` gives a stored file's first bytes (up to `max`).
 */
export async function guestTurnFiles(rows: readonly ChannelFileInRow[], seq: number, read: (fileId: string, max: number) => Promise<Uint8Array | undefined>):
  Promise<{ waiting: Array<{ name: string; note: "still being checked" | "waiting for the owner" }>; quotes: Array<{ fileId: string; name: string; text: string; cut: boolean }> }> {
  const waiting: Array<{ name: string; note: "still being checked" | "waiting for the owner" }> = [];
  const quotes: Array<{ fileId: string; name: string; text: string; cut: boolean }> = [];
  for (const r of rows) {
    if (r.seq !== seq) continue;
    const note = turnNote(r);
    if (note) { waiting.push({ name: r.name, note }); continue; }
    if (r.state !== "ready" || !r.fileId || channelFileMediaType(r.contentType) !== "text/plain") continue;
    const buf = await read(r.fileId, FL.textQuoteBytes + 1).catch(() => undefined);
    if (buf) quotes.push({ fileId: r.fileId, name: r.name, ...guestTextQuote(buf) });
  }
  return { waiting, quotes };
}

const EXT: Record<string, readonly string[]> = {
  "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/gif": [".gif"], "image/webp": [".webp"],
  "application/pdf": [".pdf"], "text/plain": [".txt"], "application/zip": [".zip"], "application/gzip": [".gz"],
};
/** §4.2 step 5: the name ends in its type's extension; a wrong one is replaced, a missing one added. */
export function fixExtension(name: string, contentType: string): string {
  const want = EXT[channelFileMediaType(contentType)];
  if (!want) return name;
  const lower = name.toLowerCase();
  if (want.some((e) => lower.endsWith(e) && name.length > e.length)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  return `${base}${want[0]}`;
}

interface Row {
  id: string; bindingId: string; pluginId: string; conversationId: string; senderLabel: string; seq: number; name: string; size: number; claimed?: number; contentType: string;
  state: ChannelFileInState; code?: PluginChannelFileInCode; fileId?: string; at: number;
  binding: ChannelBindingRow; key?: string; path?: string; cap: number; letIn: readonly string[]; attempts: number;
  timer?: ReturnType<typeof setTimeout>; ref?: string; running: boolean;
  /** The taken slot's transfer, until its done/fail: aborted when the row stops waiting for it (lead #8249). */
  transfer?: AbortController;
}
interface Ref { rowId: string; pluginId: string; bindingId: string; at: number; used: boolean }

const DAY = 24 * 60 * 60 * 1000;
const SETTLED = new Set<ChannelFileInState>(["held", "blocked", "failed", "ready", "deleted"]);

export function createChannelFilesIn(d: ChannelFilesInDeps): ChannelFilesIn {
  const rand = d.random ?? (() => randomBytes(16).toString("base64url"));
  const rows = new Map<string, Row>();
  const seen = new Map<string, string>();
  const refs = new Map<string, Ref>();
  const queue: Row[] = [];
  const running = new Map<string, number>();
  const taken = new Map<string, Array<{ at: number; bytes: number }>>();
  const waiters = new Set<() => void>();

  const view = (r: Row): ChannelFileInRow => ({
    id: r.id, bindingId: r.bindingId, pluginId: r.pluginId, conversationId: r.conversationId, senderLabel: r.senderLabel, seq: r.seq, name: r.name, size: r.size, contentType: r.contentType,
    state: r.state, ...(r.code ? { code: r.code } : {}), ...(r.fileId ? { fileId: r.fileId } : {}), tainted: true, at: r.at,
  });
  const auditIn = (r: Row) => {
    const tail = r.state === "blocked" || r.state === "failed" ? `${r.state} ${r.code}` : r.state;
    d.audit("channel.file_in", `${r.pluginId} ${r.bindingId} ${r.id} ${r.size} ${channelFileMediaType(r.contentType) || "-"} ${tail}`);
  };
  const unlink = (r: Row) => { if (r.path) { try { unlinkSync(r.path); } catch { /* already gone */ } r.path = undefined; } };
  const clearTimer = (r: Row) => { if (r.timer) { clearTimeout(r.timer); r.timer = undefined; } };
  const killRef = (r: Row) => { if (r.ref) { refs.delete(r.ref); r.ref = undefined; } };
  /** Cuts a download still running for this row (a revoke, a stall, a delete): the vendor request is aborted, not left to finish. */
  const cutTransfer = (r: Row) => { const t = r.transfer; r.transfer = undefined; t?.abort(); };
  const stopRunning = (r: Row) => {
    if (!r.running) return;
    r.running = false;
    running.set(r.pluginId, (running.get(r.pluginId) ?? 1) - 1);
    pump();
  };
  const settle = (r: Row, state: ChannelFileInState, code?: PluginChannelFileInCode) => {
    clearTimer(r); killRef(r); cutTransfer(r);
    r.state = state; r.code = code;
    if (state !== "held") r.key = undefined;
    if (state === "blocked" || state === "failed" || state === "deleted") unlink(r);
    stopRunning(r);
    if (state !== "deleted") auditIn(r);
    for (const w of [...waiters]) w();
  };

  const pendingOf = (bid: string) => [...rows.values()].filter((r) => r.bindingId === bid && r.state === "scanning").length;
  /** Q170: bytes of files accepted but not stored yet (still being checked, or held for the owner), but `r`'s own. */
  const inFlight = (r: Row) => [...rows.values()].reduce((n, x) => (x !== r && (x.state === "scanning" || x.state === "held") ? n + x.size : n), 0);
  const usage = (bid: string) => {
    const since = d.now() - DAY;
    const l = (taken.get(bid) ?? []).filter((t) => t.at > since);
    taken.set(bid, l);
    return { files: l.length, bytes: l.reduce((n, t) => n + t.bytes, 0) };
  };

  function pump() {
    for (let i = 0; i < queue.length; ) {
      const r = queue[i]!;
      if (r.state !== "scanning") { queue.splice(i, 1); continue; }
      if ((running.get(r.pluginId) ?? 0) >= FL.downloadsPerInstall) { i++; continue; }
      queue.splice(i, 1);
      start(r);
    }
  }

  function start(r: Row) {
    r.running = true;
    running.set(r.pluginId, (running.get(r.pluginId) ?? 0) + 1);
    r.attempts++;
    const ref = rand();
    r.ref = ref;
    refs.set(ref, { rowId: r.id, pluginId: r.pluginId, bindingId: r.bindingId, at: d.now(), used: false });
    r.timer = setTimeout(() => attemptFailed(r, ref, "stalled"), FL.stalledMs);
    let call: Promise<unknown>;
    try {
      const cloud = d.shared?.(r.pluginId, r.binding) === true;
      call = d.fileGet(r.pluginId, { bindingRef: d.bindingRef(r.binding), key: r.key!, saveRef: ref, ...(cloud ? { mode: "cloud" as const } : {}) });
    } catch { call = Promise.reject(new Error("throw")); }
    call.then(
      (ans) => { if (isObj(ans) && "error" in ans) attemptFailed(r, ref, "fetch_failed"); },
      () => attemptFailed(r, ref, "fetch_failed"),
    );
  }

  /** One attempt failed: the first is retried after 30 s with a new ref, the second settles `failed`. */
  function attemptFailed(r: Row, ref: string, code: PluginChannelFileInCode) {
    if (r.state !== "scanning" || r.ref !== ref) return;
    clearTimer(r); killRef(r); cutTransfer(r); unlink(r);
    if (r.attempts >= 2) { settle(r, "failed", code); return; }
    stopRunning(r);
    r.timer = setTimeout(() => { r.timer = undefined; if (r.state === "scanning") { queue.push(r); pump(); } }, FL.retryAfterMs);
  }

  function saved(r: Row, size: number) {
    clearTimer(r); killRef(r);
    if (r.claimed !== undefined && size !== r.claimed) { r.size = size; settle(r, "blocked", "size_mismatch"); return; }
    r.size = size;
    let bytes: Buffer;
    try { bytes = readFileSync(r.path!); } catch { settle(r, "failed", "fetch_failed"); return; }
    const type = detectType(bytes.subarray(0, 64));
    r.contentType = type;
    const cls = channelFileTypeClass(type, r.letIn);
    if (cls === "blocked") { settle(r, "blocked", "bad_type"); return; }
    r.name = fixExtension(r.name, type);
    if (cls === "held") { settle(r, "held"); return; }
    if (!keep(r, bytes)) { settle(r, "blocked", "quota"); return; }
    settle(r, "ready");
  }

  /** Stores the bytes when they fit, checked again now on their real size (Q170): the 1 GB channel cap, then the instance budget.
   *  False, and nothing stored, when they don't. */
  function keep(r: Row, bytes: Buffer): boolean {
    if ((d.storedBytes?.() ?? 0) + bytes.length > FL.storedBytes) return false;
    const claim = d.budget?.();
    if (claim && !claim.take(bytes.length)) { claim.release(); return false; }
    try {
      r.fileId = d.store({ binding: r.binding, seq: r.seq, name: r.name, contentType: r.contentType, bytes });
    } finally { claim?.release(); }
    unlink(r);
    return true;
  }

  return {
    accept(b, messageKey, files, posted) {
      const out: ChannelFileInRow[] = [];
      const s = d.settings(b);
      const filesOn = !!s?.in && d.manifestIn(b.pluginId, b.channelId);
      const cap = Math.min(FL.maxBytes, s?.maxBytes ?? FL.bindingBytesDefault, d.manifestMaxBytes?.(b.pluginId, b.channelId) ?? FL.maxBytes);
      for (const f of files) {
        const dk = `${b.bindingId}\0${messageKey}\0${f.key}`;
        const had = seen.get(dk);
        if (had) { const r = rows.get(had); if (r) out.push(view(r)); continue; }
        const r: Row = {
          // The held list's `fileId` (contract FILE_ID_PATTERN): f_ and 22 base64url characters.
          id: `f_${rand()}`, bindingId: b.bindingId, pluginId: b.pluginId, conversationId: b.conversationId ?? "", senderLabel: posted.senderLabel ?? "",
          seq: posted.seq, name: shownName(f.name),
          size: f.size ?? 0, claimed: f.size, contentType: f.contentType ?? "", state: "scanning", at: d.now(), binding: b, key: f.key,
          cap, letIn: s?.letIn ?? [], attempts: 0, running: false,
        };
        rows.set(r.id, r);
        seen.set(dk, r.id);
        const u = usage(b.bindingId);
        if (!filesOn) settle(r, "blocked", "files_off");
        else if (u.files >= FL.inFilesPerDay || u.bytes + (f.size ?? 0) > FL.inBytesPerDay || (d.storedBytes?.() ?? 0) + inFlight(r) + (f.size ?? 0) > FL.storedBytes) settle(r, "blocked", "quota");
        else if (f.size !== undefined && f.size > cap) settle(r, "blocked", "too_large");
        else if (pendingOf(b.bindingId) > FL.pendingPerBinding) settle(r, "blocked", "busy");
        else {
          taken.get(b.bindingId)!.push({ at: d.now(), bytes: f.size ?? 0 });
          queue.push(r);
        }
        out.push(view(r));
      }
      pump();
      return out.map((v) => view(rows.get(v.id)!));
    },

    saveSlot(pluginId, ref) {
      const e = refs.get(ref);
      if (!e || e.used || e.pluginId !== pluginId || d.now() - e.at > FL.saveRefTtlMs) return "save_used";
      e.used = true;
      const r = rows.get(e.rowId);
      if (!r || r.state !== "scanning" || r.ref !== ref) return "save_used";
      if (!d.on(r.pluginId, r.bindingId)) { attemptFailed(r, ref, "revoked"); return "revoked"; }
      const dir = join(d.quarantineDir, r.bindingId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, rand());
      const fd = openSync(path, "wx", 0o600);
      r.path = path;
      let open = true;
      const transfer = new AbortController();
      r.transfer = transfer;
      const close = () => {
        if (r.transfer === transfer) r.transfer = undefined; // finished: nothing left to cut
        if (open) { open = false; try { closeSync(fd); } catch { /* closed */ } }
      };
      const live = () => r.state === "scanning" && r.path === path;
      return {
        bindingId: r.bindingId, channelId: r.binding.channelId, maxBytes: r.cap, signal: transfer.signal,
        write: (chunk) => { if (live() && open) writeSync(fd, chunk); },
        done: (size) => { close(); if (live()) saved(r, size); },
        fail: (code) => {
          close();
          if (!live()) return;
          if (code === "too_large") { r.size = r.cap + 1; settle(r, "blocked", "too_large"); }
          else attemptFailed(r, ref, code === "revoked" ? "revoked" : "fetch_failed");
        },
      };
    },

    letIn(bid, id, who) {
      const r = rows.get(id);
      if (!r || r.bindingId !== bid || r.state !== "held" || !r.path) return undefined;
      let bytes: Buffer;
      try { bytes = readFileSync(r.path); } catch { return undefined; }
      // Q170: no room now: it stays held (the owner can free space and let it in again); the caller reads that as the store full.
      if (!keep(r, bytes)) return view(r);
      settle(r, "ready");
      d.audit("channel.file_release", `${r.pluginId} ${r.bindingId} ${r.id} let_in ${who}`);
      return view(r);
    },

    remove(bid, id, who) {
      const r = rows.get(id);
      if (!r || r.bindingId !== bid || r.state !== "held") return undefined;
      settle(r, "deleted");
      d.audit("channel.file_release", `${r.pluginId} ${r.bindingId} ${r.id} deleted ${who}`);
      return view(r);
    },

    sweep() {
      let n = 0;
      for (const r of rows.values()) if (r.state === "held" && d.now() - r.at >= FL.heldMs) { settle(r, "blocked", "expired"); n++; }
      return n;
    },

    revoke(bid) {
      for (const r of rows.values()) if (r.bindingId === bid && (r.state === "scanning" || r.state === "held")) settle(r, "failed", "revoked");
      for (const [k, e] of refs) if (e.bindingId === bid) refs.delete(k);
      try { rmSync(join(d.quarantineDir, bid), { recursive: true, force: true }); } catch { /* nothing there */ }
    },

    waitFor(ids, ms = FL.turnWaitMs) {
      const pick = () => ids.map((id) => rows.get(id)).filter((r): r is Row => !!r);
      return new Promise((resolve) => {
        const check = () => {
          if (pick().every((r) => SETTLED.has(r.state))) { finish(); return true; }
          return false;
        };
        const finish = () => { clearTimeout(t); waiters.delete(waiter); resolve(pick().map(view)); };
        const waiter = () => { check(); };
        const t = setTimeout(finish, ms);
        if (!check()) waiters.add(waiter);
      });
    },

    rows(bid) { return [...rows.values()].filter((r) => r.bindingId === bid).map(view); },
  };
}

/** cleanFileName takes the percent-encoded header form; a name with a lone surrogate can't be encoded and is "file". */
const shownName = (n: string) => { try { return cleanFileName(encodeURIComponent(n)); } catch { return "file"; } };
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
