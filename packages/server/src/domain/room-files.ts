// #484: files on a post in a shared room (D81, c4-rooms). The frame carries metadata only; the guest asks for the bytes with `room.file_get`
// and the host answers `room.file` and then `room.file_chunk` frames. Both halves live here.
//   Host: serves a file only when it is attached to a post of a room hosted here that is shared with the asking pairing; every other ask is
//         refused `not_found` (the same answer whether the file does not exist or is not theirs) and audited. 25 MB and 10 asks a minute per pairing.
//   Guest: the post is stored with each file as a row in state `fetching`; the bytes are checked against the size the host announced and
//         stored like an upload (type read from the bytes, never the declared one). Any refusal or mismatch leaves the row `unavailable` or `failed`.
// GAPS: `get()` sends a file of up to 25 MB as a loop of `d.send` calls with no backpressure from the link, so the whole file can sit in the
//       send queue at once. Bounded by the 25 MB cap and 10 asks a minute per pairing; a flow-controlled send is a later change.
import { PassThrough } from "node:stream";
import { ROOM_LIMITS, type RoomFileRef, type RoomFileRefusal } from "@orcie/contract";
import type { FileDisk } from "../adapters/file-disk.js";
import type { StoredFile } from "../ports.js";
import { detectType } from "./files.js";

/** No bytes for this long (ms) and a fetch is failed. */
const STALL_MS = 60_000;
/** Fetches in flight or queued per pairing. */
const MAX_PENDING = 40;

export interface RoomFilesDeps {
  peer(peerId: string): { state: string; name: string } | undefined;
  audit(kind: string, detail: string): void;
  now(): Date;
  send(peerId: string, type: string, body: Record<string, unknown>): boolean;
  // Host
  /** The Orcies a hosted room is shared with right now; empty for a room that is not hosted here (a mirror, a DM, gone). */
  sharedWith(roomId: string): readonly string[];
  file(id: string): StoredFile | undefined;
  disk: Pick<FileDisk, "open" | "receive" | "commit" | "discard">;
  // Guest
  store: { addFile(f: Omit<StoredFile, "messageSeq">): void; setFileState(id: string, state: "ready" | "fetching" | "unavailable" | "failed", ready?: { size: number; contentType: string }): void };
  newId(): string;
  /** One claim on the instance's file budget (uploadBudget.start). */
  budget(): { take(n: number): boolean; release(): void };
  /** The owner's page should refetch the post: its file changed state. */
  changed(conversationId: string): void;
  setTimer?: (fn: () => void, ms: number) => { unref?(): void; };
  clearTimer?: (t: unknown) => void;
}

interface Fetch {
  peerId: string; roomId: string; conversationId: string; remoteId: string; guestId: string; declared: number;
  asked: boolean; size?: number; chunks?: number; next: number; got: number; pass?: PassThrough; finished?: Promise<void>;
  claim?: { take(n: number): boolean; release(): void }; timer?: ReturnType<typeof setTimeout>; ended: boolean;
}

export interface RoomFiles {
  /** Guest: the placeholder rows for the files of a post, in the order of `files` (undefined where the ref was refused outright); the fetches start once `go()` is called. */
  prepare(r: { peerId: string; roomId: string; conversationId: string; files: readonly RoomFileRef[] }): { ids: string[]; go(): void };
  /** Host: `room.file_get` from `peerId`. */
  get(peerId: string, f: { roomId: string; fileId: string }): Promise<void>;
  /** Guest: `room.file` and `room.file_chunk`. */
  onFile(peerId: string, f: { roomId: string; fileId: string; result: "ok" | RoomFileRefusal; size?: number; chunks?: number }): void;
  onChunk(peerId: string, f: { roomId: string; fileId: string; n: number; data: string }): void;
  peerCut(peerId: string): void;
  close(): void;
}

const key = (peerId: string, fileId: string) => `${peerId}\u0000${fileId}`;
/** A content type that is safe to show as text: type/subtype characters only. */
export const safeType = (s: string): string => (/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,60}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,60}$/.test(s) ? s.toLowerCase() : "application/octet-stream");

export function createRoomFiles(d: RoomFilesDeps): RoomFiles {
  // ---- Host ----
  const asks = new Map<string, number[]>();
  const rateOk = (peerId: string): boolean => {
    const t = d.now().getTime(), from = t - 60_000;
    const list = (asks.get(peerId) ?? []).filter((x) => x > from);
    if (list.length >= ROOM_LIMITS.fileGetsPerMinute) { asks.set(peerId, list); return false; }
    list.push(t); asks.set(peerId, list); return true;
  };
  const refuseGet = (peerId: string, f: { roomId: string; fileId: string }, result: RoomFileRefusal, why: string) => {
    d.audit("room.file_refused", `pairing ${peerId}: file ${f.fileId} in room ${f.roomId}: ${why}`);
    // A refusal carries no size and no chunks.
    d.send(peerId, "room.file", { roomId: f.roomId, fileId: f.fileId, result });
  };
  async function get(peerId: string, f: { roomId: string; fileId: string }): Promise<void> {
    const p = d.peer(peerId);
    if (!p || p.state !== "active") return d.audit("room.file_refused", `pairing ${peerId}: file ${f.fileId}: pairing_not_active`);
    if (!rateOk(peerId)) return refuseGet(peerId, f, "rate", "rate");
    const file = d.file(f.fileId);
    // Attached to a post (not an upload waiting for one), of the room the guest named, which is shared with this pairing now; a file this Orcie itself
    // fetched from another Orcie is never passed on.
    if (!file || file.messageSeq === null || file.state !== undefined || file.remoteId !== undefined || file.conversationId !== f.roomId || !d.sharedWith(f.roomId).includes(peerId)) return refuseGet(peerId, f, "not_found", "not_found");
    if (file.size > ROOM_LIMITS.fileMaxBytes) return refuseGet(peerId, f, "too_large", "too_large");
    const opened = d.disk.open(file.id);
    if (!opened) return refuseGet(peerId, f, "not_found", "no_bytes");
    const chunks = Math.ceil(opened.size / ROOM_LIMITS.fileChunkBytes);
    if (opened.size > ROOM_LIMITS.fileMaxBytes) { opened.stream.destroy(); return refuseGet(peerId, f, "too_large", "too_large"); }
    if (!d.send(peerId, "room.file", { roomId: f.roomId, fileId: f.fileId, result: "ok", size: opened.size, chunks })) { opened.stream.destroy(); return d.audit("room.file_refused", `pairing ${peerId}: file ${f.fileId}: link_down`); }
    let n = 0; let sent = 0; let pending = Buffer.alloc(0);
    const flush = (b: Buffer): boolean => { const ok = d.send(peerId, "room.file_chunk", { roomId: f.roomId, fileId: f.fileId, n: n++, data: b.toString("base64") }); if (ok) sent += b.length; return ok; };
    try {
      for await (const c of opened.stream as AsyncIterable<Buffer>) {
        pending = Buffer.concat([pending, c]);
        while (pending.length >= ROOM_LIMITS.fileChunkBytes) {
          if (!flush(pending.subarray(0, ROOM_LIMITS.fileChunkBytes))) throw new Error("link_down");
          pending = pending.subarray(ROOM_LIMITS.fileChunkBytes);
          if (n % 16 === 0) await new Promise<void>((ok) => setImmediate(ok)); // other frames get their turn
        }
      }
      if (pending.length > 0 && !flush(pending)) throw new Error("link_down");
    } catch (e) { opened.stream.destroy(); return d.audit("room.file_refused", `pairing ${peerId}: file ${f.fileId}: ${e instanceof Error ? e.message : "read_failed"} after ${sent} bytes`); }
    d.audit("room.file_served", `pairing ${peerId}: file ${file.id} in room ${f.roomId}, ${sent} bytes`);
  }

  // ---- Guest ----
  const fetches = new Map<string, Fetch>();
  const queue = new Map<string, Fetch[]>(); // per pairing: asks waiting for the rate window
  const sentAt = new Map<string, number[]>();
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  const arm = (fx: Fetch) => {
    if (fx.timer) clearTimeout(fx.timer);
    fx.timer = setTimeout(() => end(fx, "failed", "stalled"), STALL_MS); fx.timer.unref?.();
  };
  const end = (fx: Fetch, state: "ready" | "unavailable" | "failed", why: string, ready?: { size: number; contentType: string }): void => {
    if (fx.ended) return; fx.ended = true;
    if (fx.timer) clearTimeout(fx.timer);
    fetches.delete(key(fx.peerId, fx.remoteId));
    const q = queue.get(fx.peerId); if (q) queue.set(fx.peerId, q.filter((x) => x !== fx));
    fx.claim?.release();
    if (state !== "ready") { fx.pass?.destroy(); d.audit("room.file_unavailable", `pairing ${fx.peerId}: file ${fx.remoteId} in room ${fx.roomId}: ${why}`); }
    try { d.store.setFileState(fx.guestId, state, ready); } catch { /* the post was deleted meanwhile */ }
    d.changed(fx.conversationId);
  };
  const drain = () => {
    drainTimer = undefined;
    const now = d.now().getTime();
    let wait = 0;
    for (const [peerId, q] of queue) {
      const list = (sentAt.get(peerId) ?? []).filter((t) => t > now - 60_000);
      while (q.length > 0 && list.length < ROOM_LIMITS.fileGetsPerMinute) {
        const fx = q.shift()!;
        if (fx.ended) continue;
        if (d.peer(peerId)?.state !== "active") { end(fx, "failed", "pairing_not_active"); continue; }
        fx.asked = true; list.push(now); arm(fx);
        if (!d.send(peerId, "room.file_get", { roomId: fx.roomId, fileId: fx.remoteId })) end(fx, "failed", "link_down");
      }
      sentAt.set(peerId, list);
      if (q.length > 0 && list[0] !== undefined) wait = Math.max(wait, list[0]! + 60_000 - now + 50);
    }
    if (wait > 0) { drainTimer = setTimeout(drain, wait); drainTimer.unref?.(); }
  };

  return {
    prepare(r) {
      const ids: string[] = []; const todo: Fetch[] = [];
      const now = d.now().toISOString();
      for (const ref of r.files) {
        const guestId = d.newId();
        const tooBig = ref.size > ROOM_LIMITS.fileMaxBytes;
        const pendingForPeer = [...fetches.values()].filter((x) => x.peerId === r.peerId).length;
        const overCap = pendingForPeer + todo.length >= MAX_PENDING;
        d.store.addFile({ id: guestId, conversationId: r.conversationId, name: ref.name, contentType: safeType(ref.contentType), size: ref.size, createdAt: now,
          state: tooBig || overCap ? "unavailable" : "fetching", remoteId: ref.fileId });
        ids.push(guestId);
        if (tooBig || overCap) { d.audit("room.file_unavailable", `pairing ${r.peerId}: file ${ref.fileId} in room ${r.roomId}: ${tooBig ? "too_large" : "too_many"}`); continue; }
        todo.push({ peerId: r.peerId, roomId: r.roomId, conversationId: r.conversationId, remoteId: ref.fileId, guestId, declared: ref.size, asked: false, next: 0, got: 0, ended: false });
      }
      return { ids, go: () => {
        for (const fx of todo) {
          if (fetches.has(key(fx.peerId, fx.remoteId))) {
            d.store.setFileState(fx.guestId, "failed"); d.audit("room.file_unavailable", `pairing ${fx.peerId}: file ${fx.remoteId} in room ${fx.roomId}: duplicate_in_flight`); d.changed(fx.conversationId); continue;
          } // the same file twice in flight: the second is not asked
          fetches.set(key(fx.peerId, fx.remoteId), fx);
          const q = queue.get(fx.peerId) ?? []; q.push(fx); queue.set(fx.peerId, q);
        }
        drain();
      } };
    },
    get,
    onFile(peerId, f) {
      const fx = fetches.get(key(peerId, f.fileId));
      if (!fx || !fx.asked || fx.roomId !== f.roomId || fx.size !== undefined) return d.audit("room.refused", `pairing ${peerId}: room.file refused: not_asked`);
      if (f.result !== "ok") return end(fx, f.result === "rate" ? "failed" : "unavailable", f.result);
      const size = f.size!; // the parser guarantees size and chunks for ok
      if (size > ROOM_LIMITS.fileMaxBytes) return end(fx, "unavailable", "too_large");
      fx.size = size; fx.chunks = f.chunks!;
      const claim = d.budget(); fx.claim = claim;
      const pass = new PassThrough(); fx.pass = pass;
      fx.finished = d.disk.receive(pass, { maxBytes: ROOM_LIMITS.fileMaxBytes, take: claim.take }).then((got) => {
        if (fx.ended) { if (got.ok) d.disk.discard(got.tmp); return; }
        if (!got.ok) return end(fx, "failed", got.code);
        if (got.size !== size || fx.got !== size) { d.disk.discard(got.tmp); return end(fx, "failed", "size_mismatch"); }
        try { d.disk.commit(got.tmp, fx.guestId); } catch { d.disk.discard(got.tmp); return end(fx, "failed", "write_failed"); }
        end(fx, "ready", "stored", { size: got.size, contentType: detectType(got.head) });
        d.audit("room.file_fetched", `pairing ${peerId}: file ${fx.remoteId} in room ${fx.roomId}, ${got.size} bytes`);
      }, () => end(fx, "failed", "write_failed"));
      arm(fx);
      if (f.chunks === 0) pass.end();
    },
    onChunk(peerId, f) {
      const fx = fetches.get(key(peerId, f.fileId));
      if (!fx || fx.size === undefined || fx.roomId !== f.roomId || !fx.pass) return d.audit("room.refused", `pairing ${peerId}: room.file_chunk refused: not_asked`);
      if (f.n !== fx.next || f.n >= fx.chunks!) return end(fx, "failed", "chunk_order");
      const bytes = Buffer.from(f.data, "base64");
      if (fx.got + bytes.length > fx.size) return end(fx, "failed", "size_mismatch");
      fx.next++; fx.got += bytes.length; arm(fx);
      fx.pass.write(bytes);
      if (fx.next === fx.chunks) fx.pass.end();
    },
    peerCut(peerId) { for (const fx of [...fetches.values()]) if (fx.peerId === peerId) end(fx, "failed", "pairing_cut"); asks.delete(peerId); sentAt.delete(peerId); queue.delete(peerId); },
    close() { if (drainTimer) clearTimeout(drainTimer); for (const fx of [...fetches.values()]) end(fx, "failed", "closing"); },
  };
}
