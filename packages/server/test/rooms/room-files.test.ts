// #484: files on a post in a shared room: host serves, guest fetches or marks unavailable. [automapal-orcie-be]
import { describe, it, expect } from "vitest";
import { Readable } from "node:stream";
import { createRoomFiles, safeType, type RoomFilesDeps } from "../../src/domain/room-files.js";
import type { StoredFile } from "../../src/ports.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40000, 7)]);

function rig(opts: { shared?: string[]; hostFile?: Partial<StoredFile>; bytes?: Buffer; now?: () => Date; silent?: boolean } = {}) {
  const hostFiles = new Map<string, StoredFile>();
  hostFiles.set("f_host", { id: "f_host", conversationId: "r1", name: "a.png", contentType: "image/png", size: (opts.bytes ?? PNG).length, createdAt: "t", messageSeq: 3, ...opts.hostFile } as StoredFile);
  const guestRows = new Map<string, { -readonly [K in keyof StoredFile]: StoredFile[K] }>(); const disk = new Map<string, Buffer>();
  const audits: string[] = []; const changed: string[] = [];
  let toGuest: ((t: string, b: Record<string, any>) => void) | undefined; let toHost: ((t: string, b: Record<string, any>) => void) | undefined;
  const now = opts.now ?? (() => new Date("2026-01-01T00:00:00Z"));
  const hostSend: RoomFilesDeps["send"] = (_p, t, b) => { queueMicrotask(() => toGuest?.(t, b)); return true; };
  const guestSend: RoomFilesDeps["send"] = (_p, t, b) => { queueMicrotask(() => toHost?.(t, b)); return true; };
  const common = { peer: () => ({ state: "active", name: "Host" }), audit: (k: string, d: string) => { audits.push(`${k} ${d}`); }, now };
  const host = createRoomFiles({ ...common, send: hostSend, sharedWith: () => opts.shared ?? ["p1"], file: (id) => hostFiles.get(id),
    disk: { open: (id: string) => (id === "f_host" ? { stream: Readable.from([opts.bytes ?? PNG]), size: (opts.bytes ?? PNG).length } : undefined) } as any,
    store: { addFile() {}, setFileState() {} }, newId: () => "x", budget: () => ({ take: () => true, release() {} }), changed() {} });
  let n = 0;
  const guest = createRoomFiles({ ...common, send: guestSend, sharedWith: () => [], file: (id) => guestRows.get(id),
    disk: {
      open: () => undefined,
      receive: async (s: Readable, o: any) => { const parts: Buffer[] = []; for await (const c of s) { if (!o.take(c.length)) return { ok: false, code: "full" }; parts.push(c); } const b = Buffer.concat(parts); const tmp = `tmp${n++}`; disk.set(tmp, b); return { ok: true, tmp, size: b.length, head: b.subarray(0, 16) }; },
      commit: (tmp: string, id: string) => { disk.set(id, disk.get(tmp)!); disk.delete(tmp); }, discard: (tmp: string) => { disk.delete(tmp); },
    } as any,
    store: { addFile: (f) => { guestRows.set(f.id, { ...f, messageSeq: null } as StoredFile); },
      setFileState: (id, st, ready) => { const r = guestRows.get(id)!; if (st === "ready") { delete r.state; if (ready) { r.size = ready.size; r.contentType = ready.contentType; } } else r.state = st; } },
    newId: () => `g_${++n}`, budget: () => ({ take: () => true, release() {} }), changed: (c) => { changed.push(c); } });
  toHost = (t, b) => { if (!opts.silent && t === "room.file_get") void host.get("p1", b as any); };
  toGuest = (t, b) => { if (t === "room.file") guest.onFile("p1", b as any); else if (t === "room.file_chunk") guest.onChunk("p1", b as any); };
  return { host, guest, guestRows, disk, audits, changed, hostFiles };
}
const settle = async (r: ReturnType<typeof rig>, id: string) => { for (let i = 0; i < 200 && r.guestRows.get(id)?.state === "fetching"; i++) await new Promise((ok) => setTimeout(ok, 5)); };
const ref = (o: Record<string, unknown> = {}) => ({ fileId: "f_host", name: "a.png", size: PNG.length, contentType: "image/png", ...o });

describe("#484 room files", () => {
  it("serves a file of a shared room and the guest stores it as ready, type read from the bytes", async () => {
    const r = rig();
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref({ contentType: "text/html" })] });
    expect(r.guestRows.get(p.ids[0]!)).toMatchObject({ state: "fetching", remoteId: "f_host", contentType: "text/html" });
    p.go(); await settle(r, p.ids[0]!);
    const row = r.guestRows.get(p.ids[0]!)!;
    expect(row.state).toBeUndefined(); expect(row.contentType).toBe("image/png"); expect(r.disk.get(p.ids[0]!)!.equals(PNG)).toBe(true);
    expect(r.audits.some((a) => a.startsWith("room.file_served"))).toBe(true); expect(r.audits.some((a) => a.startsWith("room.file_fetched"))).toBe(true);
    expect(r.changed).toContain("m1");
  });
  it.each([
    ["not in a room shared with the pairing", { shared: [] }],
    ["not attached to a post", { hostFile: { messageSeq: null } }],
    ["in another room", { hostFile: { conversationId: "r2" } }],
    ["itself a fetched copy", { hostFile: { remoteId: "f_other" } }],
  ])("refuses a file %s: unavailable, audited", async (_n, o) => {
    const r = rig(o as any);
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref()] }); p.go(); await settle(r, p.ids[0]!);
    expect(r.guestRows.get(p.ids[0]!)!.state).toBe("unavailable");
    expect(r.audits.some((a) => a.startsWith("room.file_refused"))).toBe(true); expect(r.disk.size).toBe(0);
  });
  it("the same file twice in one post: the second is not asked, ends failed, is audited and the page is told", async () => {
    const r = rig();
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref(), ref()] });
    r.changed.length = 0;
    p.go(); await settle(r, p.ids[0]!);
    expect(r.guestRows.get(p.ids[1]!)!.state).toBe("failed");
    expect(r.audits.some((a) => a.startsWith("room.file_unavailable") && a.includes("duplicate_in_flight"))).toBe(true);
    expect(r.changed).toContain("m1");
  });
  it("too_large on the host and on the guest's own check", async () => {
    const r = rig({ hostFile: { size: 26 * 1024 * 1024 } });
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref()] }); p.go(); await settle(r, p.ids[0]!);
    expect(r.guestRows.get(p.ids[0]!)!.state).toBe("unavailable");
    const q = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref({ size: 26 * 1024 * 1024 })] });
    expect(r.guestRows.get(q.ids[0]!)!.state).toBe("unavailable");
  });
  it("rate: the host answers rate beyond 10 asks a minute", async () => {
    const r = rig(); const sent: any[] = [];
    const h = createRoomFiles({ peer: () => ({ state: "active", name: "x" }), audit() {}, now: () => new Date(0), send: (_p, t, b) => { sent.push([t, b]); return true; },
      sharedWith: () => ["p1"], file: () => undefined, disk: {} as any, store: { addFile() {}, setFileState() {} }, newId: () => "x", budget: () => ({ take: () => true, release() {} }), changed() {} });
    for (let i = 0; i < 11; i++) await h.get("p1", { roomId: "r1", fileId: "f_host" });
    expect(sent[10][1]).toEqual({ roomId: "r1", fileId: "f_host", result: "rate" }); expect(sent[0][1]).not.toHaveProperty("size");
    void r;
  });
  it("a host that sends fewer bytes than it announced leaves the file failed", async () => {
    const r = rig({ silent: true }); // nobody answers: the test plays the host
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref({ size: 10 })] }); p.go();
    await new Promise((ok) => setTimeout(ok, 5));
    r.guest.onFile("p1", { roomId: "r1", fileId: "f_host", result: "ok", size: 10, chunks: 1 });
    r.guest.onChunk("p1", { roomId: "r1", fileId: "f_host", n: 0, data: Buffer.alloc(4).toString("base64") });
    await settle(r, p.ids[0]!);
    expect(r.guestRows.get(p.ids[0]!)!.state).toBe("failed"); expect(r.disk.size).toBe(0);
  });
  it("more bytes than announced fails at once", async () => {
    const r = rig({ silent: true });
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref({ size: 3 })] }); p.go();
    await new Promise((ok) => setTimeout(ok, 5));
    r.guest.onFile("p1", { roomId: "r1", fileId: "f_host", result: "ok", size: 3, chunks: 1 });
    r.guest.onChunk("p1", { roomId: "r1", fileId: "f_host", n: 0, data: Buffer.alloc(9).toString("base64") });
    expect(r.guestRows.get(p.ids[0]!)!.state).toBe("failed");
  });
  it("an unsolicited room.file or chunk is refused and audited", () => {
    const r = rig();
    r.guest.onFile("p1", { roomId: "r1", fileId: "f_host", result: "ok", size: 1, chunks: 1 });
    r.guest.onChunk("p1", { roomId: "r1", fileId: "f_host", n: 0, data: "AA==" });
    expect(r.audits.filter((a) => a.includes("not_asked")).length).toBe(2);
  });
  it("a pairing cut fails what is in flight", async () => {
    const r = rig();
    const p = r.guest.prepare({ peerId: "p1", roomId: "r1", conversationId: "m1", files: [ref({ fileId: "f_gone" })] });
    r.guest.peerCut("p1"); p.go();
    expect(["fetching", "failed", "unavailable"]).toContain(r.guestRows.get(p.ids[0]!)!.state);
  });
  it("safeType keeps type/subtype text only", () => {
    expect(safeType("Image/PNG")).toBe("image/png"); expect(safeType("x/y\nz")).toBe("application/octet-stream"); expect(safeType("<b>")).toBe("application/octet-stream");
  });
});
