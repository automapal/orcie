// #1794 slice 2 [automapal-orcie-be-4]: the d1794 §10.2 inbound list, end to end on channel-files-in.ts with a real quarantine
// folder, a fake plugin `channel.file_get` and a fake file store. The fetch-level parts of items 1, 6 and 7 are also in
// 1794-s2-fetch-save.test.ts; item 8 (a guest image taints the turn) is in test/router/routing.test.ts ("d1794 §10.2 item 8").
// The §5 turn wait and the §3.1 `channel.deliver` refusals (too_many_files, bad_file) are at the end.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILE_ID_PATTERN, PLUGIN_CHANNEL_FILE_LIMITS as FL, channelFileTypeClass, type PluginChatChannelEntry, type PluginGrants } from "@orcie/contract";
import { detectType } from "../../src/domain/files.js";
import { createPluginFetch, type PluginFetchSaveSlot } from "../../src/adapters/plugin-fetch.js";
import {
  createChannelFilesIn, heldFiles, releaseHeld, turnNote, type ChannelFilesIn, type ChannelFilesInSettings,
} from "../../src/domain/channel-files-in.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, heldWake, type GuestPost, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";
import type { AuditEvent, ChannelBindingRow } from "../../src/ports.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const classOf = (head: Uint8Array, letIn: readonly string[] = []) => channelFileTypeClass(detectType(head), letIn);
const PDF = bytes("%PDF-1.7\n%âãÏÓ\n1 0 obj\n");
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

const PID = "acme-chat";
const binding = (bindingId: string, pluginId = PID): ChannelBindingRow => ({
  bindingId, pluginId, channelId: "chat", groupLabel: "#g", conversationId: `c-${bindingId}`, agentId: "ag-1",
  grant: "discuss", senders: "all", state: "on", createdBy: "owner",
} as ChannelBindingRow);

type FileGet = { pluginId: string; bindingRef: string; key: string; saveRef: string };
/** What the fake plugin does on `channel.file_get`: by default it saves the key's bytes into its saveRef's slot. */
type Serve = (fi: ChannelFilesIn, call: FileGet) => Promise<unknown>;
const saveBytes = (content: Record<string, Uint8Array>): Serve => async (fi, c) => {
  await Promise.resolve();
  const s = fi.saveSlot(c.pluginId, c.saveRef);
  if (typeof s === "string") return { error: s };
  const b = content[c.key]!;
  s.write(b);
  s.done(b.length);
  return {};
};

function setup(o: { settings?: ChannelFilesInSettings; serve?: Serve; content?: Record<string, Uint8Array> } = {}) {
  const q = join(tmp("orcie-1794in-"), "quarantine");
  const audit: string[] = [];
  const calls: FileGet[] = [];
  const stored: Array<{ bindingId: string; seq: number; name: string; contentType: string; bytes: Buffer }> = [];
  const off = new Set<string>();
  let clock = Date.UTC(2026, 11, 1, 12);
  let n = 0;
  const serve = o.serve ?? saveBytes(o.content ?? {});
  const settings = "settings" in o ? o.settings : { in: true, maxBytes: FL.bindingBytesDefault, letIn: [] };
  const fi: ChannelFilesIn = createChannelFilesIn({
    settings: () => settings,
    manifestIn: () => true,
    bindingRef: (b) => `ref-${b.bindingId}`,
    fileGet: (pluginId, p) => { const c = { pluginId, ...p }; calls.push(c); return serve(fi, c); },
    store: (f) => { stored.push({ bindingId: f.binding.bindingId, seq: f.seq, name: f.name, contentType: f.contentType, bytes: f.bytes }); return `file-${stored.length}`; },
    on: (_pid, bid) => !off.has(bid),
    audit: (kind, detail) => { audit.push(`${kind} ${detail}`); },
    now: () => clock,
    quarantineDir: q,
    random: () => `r${++n}`,
  });
  const files = (bid?: string): string[] => {
    const root = bid ? join(q, bid) : q;
    try { return readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)); } catch { return []; }
  };
  return { fi, q, audit, calls, stored, off, files, tick: (ms: number) => { clock += ms; } };
}
const until = async (fi: ChannelFilesIn, ids: string[]) => fi.waitFor(ids, 5_000);

describe("d1794 §10.2 inbound", () => {
  it("1: an over-cap download stops at cap + 1 and leaves nothing in quarantine or the store", async () => {
    const cap = FL.maxBytesMin;
    let fetch!: ReturnType<typeof createPluginFetch>;
    const t = setup({
      settings: { in: true, maxBytes: cap, letIn: [] },
      // The plugin does what a real one does: a `fetch` with `saveTo` its saveRef, and it doesn't claim a size.
      serve: async (_fi, c) => { await fetch({ url: "https://files.acme.example/f/1", method: "GET", saveTo: c.saveRef }).catch(() => undefined); return {}; },
    });
    fetch = createPluginFetch({
      pluginId: PID, grants: { net: ["files.acme.example"], secrets: [] }, secretValue: () => undefined,
      resolve: async () => ["93.184.216.34"],
      audit: { record: (_e: AuditEvent) => {}, recent: () => [], page: () => [] },
      own: new Set<string>(),
      request: async () => new Response(new Uint8Array(cap * 4).fill(7), { status: 200 }),
      saveSlot: (ref) => t.fi.saveSlot(PID, ref),
    });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "big.bin" }], { seq: 3 });
    const [done] = await until(t.fi, [row!.id]);
    expect(done).toMatchObject({ state: "blocked", code: "too_large", size: cap + 1, tainted: true });
    expect(t.files()).toEqual([]);
    expect(t.stored).toEqual([]);
    expect(t.audit).toContain(`channel.file_in ${PID} b-A ${row!.id} ${cap + 1} - blocked too_large`);
  });

  it("2: a PDF named .png is typed by its bytes as a PDF and let in", () => {
    expect(detectType(PDF)).toBe("application/pdf");
    expect(classOf(PDF)).toBe("in");
  });
  it("2: ...and is stored as a PDF with the name's extension fixed to .pdf", async () => {
    const t = setup({ content: { k1: PDF, k2: PDF, k3: PDF } });
    const rows = t.fi.accept(binding("b-A"), "m1", [
      { key: "k1", name: "invoice.png", size: PDF.length, contentType: "image/png" },
      { key: "k2", name: "run.exe", size: PDF.length },
      { key: "k3", name: "notes" },
    ], { seq: 4 });
    const done = await until(t.fi, rows.map((r) => r.id));
    expect(done.map((r) => [r.state, r.name, r.contentType, r.fileId])).toEqual([
      ["ready", "invoice.pdf", "application/pdf", "file-1"], ["ready", "run.pdf", "application/pdf", "file-2"], ["ready", "notes.pdf", "application/pdf", "file-3"],
    ]);
    expect(t.stored.map((s) => [s.bindingId, s.seq, s.name, s.contentType, s.bytes.equals(Buffer.from(PDF))])).toEqual([
      ["b-A", 4, "invoice.pdf", "application/pdf", true], ["b-A", 4, "run.pdf", "application/pdf", true], ["b-A", 4, "notes.pdf", "application/pdf", true],
    ]);
    // A let-in file's quarantine copy is gone once it is stored.
    expect(t.files()).toEqual([]);
    expect(t.audit.filter((l) => l.startsWith("channel.file_in"))).toEqual(rows.map((r) => `channel.file_in ${PID} b-A ${r.id} ${PDF.length} application/pdf ready`));
  });
  it("2: a claimed size that doesn't match the bytes is blocked size_mismatch and not stored", async () => {
    const t = setup({ content: { k1: PDF } });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.pdf", size: PDF.length + 1 }], { seq: 1 });
    expect((await until(t.fi, [row!.id]))[0]).toMatchObject({ state: "blocked", code: "size_mismatch", size: PDF.length });
    expect(t.stored).toEqual([]);
    expect(t.files()).toEqual([]);
  });

  it("3: text/plain with a charset is let in", () => {
    expect(detectType(bytes("hello\nworld\n"))).toBe("text/plain; charset=utf-8");
    expect(classOf(bytes("hello\nworld\n"))).toBe("in");
  });

  it("4: markup and unknown bytes are blocked, and an owner letIn can't move them", () => {
    for (const head of [bytes("<svg onload=x>"), bytes("<!doctype html><p>"), new Uint8Array([0, 1, 2, 3, 0xff])]) {
      expect(classOf(head)).toBe("blocked");
      expect(classOf(head, ["application/octet-stream", "image/svg+xml", "text/html"])).toBe("blocked");
    }
  });
  it("4: ...and such a file is deleted from quarantine, not stored", async () => {
    const t = setup({ content: { k1: bytes("<!doctype html><script>x</script>") } });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "page.html" }], { seq: 1 });
    expect((await until(t.fi, [row!.id]))[0]).toMatchObject({ state: "blocked", code: "bad_type" });
    expect(t.stored).toEqual([]);
    expect(t.files()).toEqual([]);
  });

  it("5: a zip is held until the binding's letIn names it", () => {
    expect(classOf(ZIP)).toBe("held");
    expect(classOf(ZIP, ["application/zip"])).toBe("in");
  });
  it("5: a held zip the owner lets in is stored, audited channel.file_release, and its row is still tainted", async () => {
    const t = setup({ content: { k1: ZIP } });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "logs" }], { seq: 9 });
    const [held] = await until(t.fi, [row!.id]);
    expect(held).toMatchObject({ state: "held", name: "logs.zip", contentType: "application/zip", tainted: true });
    expect(held!.fileId).toBeUndefined();
    expect(t.stored).toEqual([]);
    // Held: one file, in its own binding's folder, owner-only.
    const [path] = t.files("b-A");
    expect(t.files()).toEqual([path]);
    expect(statSync(path!).mode & 0o777).toBe(0o600);
    expect(readFileSync(path!).equals(Buffer.from(ZIP))).toBe(true);

    // Only the binding's own owner view can let it in.
    expect(t.fi.letIn("b-other", row!.id, "owner")).toBeUndefined();
    const out = t.fi.letIn("b-A", row!.id, "owner");
    expect(out).toMatchObject({ state: "ready", fileId: "file-1", name: "logs.zip", tainted: true });
    expect(t.stored).toMatchObject([{ bindingId: "b-A", seq: 9, name: "logs.zip", contentType: "application/zip" }]);
    expect(t.files()).toEqual([]);
    expect(t.audit.slice(-2)).toEqual([
      `channel.file_in ${PID} b-A ${row!.id} ${ZIP.length} application/zip ready`,
      `channel.file_release ${PID} b-A ${row!.id} let_in owner`,
    ]);
    // A second let in does nothing.
    expect(t.fi.letIn("b-A", row!.id, "owner")).toBeUndefined();
    expect(t.stored).toHaveLength(1);
  });
  it("§4.3: a row carries the room, the guest's shown name and an id the held-files routes accept", () => {
    const fi = createChannelFilesIn({
      settings: () => undefined, manifestIn: () => true, bindingRef: () => "r", fileGet: async () => ({}), store: () => "x",
      on: () => true, audit: () => {}, now: () => 0, quarantineDir: join(tmp("orcie-1794id-"), "quarantine"),
    });
    const [r] = fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.zip" }], { seq: 3, senderLabel: "Ann (guest · Acme · #g)" });
    expect(r!.id).toMatch(FILE_ID_PATTERN);
    expect(r).toMatchObject({ conversationId: "c-b-A", senderLabel: "Ann (guest · Acme · #g)", seq: 3, state: "blocked", code: "files_off" });
    // No label handed over: an empty one, not undefined.
    expect(fi.accept(binding("b-A"), "m2", [{ key: "k2", name: "b.zip" }], { seq: 4 })[0]!.senderLabel).toBe("");
  });

  it("5: a held file the owner deletes is gone and audited; one left 7 days is blocked expired", async () => {
    const t = setup({ content: { k1: ZIP, k2: ZIP } });
    const rows = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.zip" }, { key: "k2", name: "b.zip" }], { seq: 1 });
    await until(t.fi, rows.map((r) => r.id));
    expect(t.fi.remove("b-A", rows[0]!.id, "owner")).toMatchObject({ state: "deleted" });
    expect(t.audit.at(-1)).toBe(`channel.file_release ${PID} b-A ${rows[0]!.id} deleted owner`);
    expect(t.files()).toHaveLength(1);
    t.tick(FL.heldMs - 1);
    expect(t.fi.sweep()).toBe(0);
    t.tick(1);
    expect(t.fi.sweep()).toBe(1);
    expect(t.fi.rows("b-A").map((r) => [r.state, r.code])).toEqual([["deleted", undefined], ["blocked", "expired"]]);
    expect(t.files()).toEqual([]);
    expect(t.stored).toEqual([]);
  });

  it("§4.3 routes: the held list is held rows oldest first; let in / delete answer 404 for another binding's file and 409 not_held", async () => {
    const t = setup({ content: { k1: ZIP, k2: ZIP, k3: PDF, k4: ZIP } });
    const t0 = Date.UTC(2026, 11, 1, 12);
    const [a] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.zip" }], { seq: 1, senderLabel: "Ann" });
    t.tick(1000);
    const [b, pdf] = t.fi.accept(binding("b-A"), "m2", [{ key: "k2", name: "b.zip" }, { key: "k3", name: "c.pdf" }], { seq: 2, senderLabel: "Bo" });
    const [other] = t.fi.accept(binding("b-B"), "m3", [{ key: "k4", name: "d.zip" }], { seq: 1 });
    await until(t.fi, [a!.id, b!.id, pdf!.id, other!.id]);
    expect(heldFiles(t.fi.rows("b-A"))).toEqual([
      { id: a!.id, bindingId: "b-A", conversationId: "c-b-A", seq: 1, name: "a.zip", contentType: "application/zip", size: ZIP.length, senderLabel: "Ann",
        heldAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + FL.heldMs).toISOString() },
      expect.objectContaining({ id: b!.id, seq: 2, senderLabel: "Bo", heldAt: new Date(t0 + 1000).toISOString() }),
    ]);

    // Another binding's file and an unknown one are 404; a file that isn't held (a let-in PDF) is 409.
    expect(releaseHeld(t.fi, "b-A", other!.id, "let_in", "owner")).toEqual({ ok: false, status: 404, code: "not_found" });
    expect(releaseHeld(t.fi, "b-A", "f_nope", "delete", "owner")).toEqual({ ok: false, status: 404, code: "not_found" });
    expect(releaseHeld(t.fi, "b-A", pdf!.id, "let_in", "owner")).toEqual({ ok: false, status: 409, code: "not_held" });
    expect(t.fi.rows("b-B")[0]!.state).toBe("held");

    const inA = releaseHeld(t.fi, "b-A", a!.id, "let_in", "owner");
    expect(inA).toMatchObject({ ok: true, attachment: { id: a!.id, state: "ready", fileId: expect.any(String), tainted: true } });
    expect(t.audit.at(-1)).toBe(`channel.file_release ${PID} b-A ${a!.id} let_in owner`);
    expect(releaseHeld(t.fi, "b-A", a!.id, "delete", "owner")).toEqual({ ok: false, status: 409, code: "not_held" });
    expect(releaseHeld(t.fi, "b-A", b!.id, "delete", "owner")).toMatchObject({ ok: true, attachment: { state: "deleted" } });
    expect(t.audit.at(-1)).toBe(`channel.file_release ${PID} b-A ${b!.id} deleted owner`);
    expect(releaseHeld(t.fi, "b-A", b!.id, "let_in", "owner")).toEqual({ ok: false, status: 409, code: "not_held" });
    expect(heldFiles(t.fi.rows("b-A"))).toEqual([]);

    // Still held but its quarantine copy is gone: it can't be let in, so it reads as not held.
    for (const p of t.files("b-B")) rmSync(p);
    expect(releaseHeld(t.fi, "b-B", other!.id, "let_in", "owner")).toEqual({ ok: false, status: 409, code: "not_held" });
  });

  it("6: channel.file_get hands out a saveRef that is one-use, lives 2 min and fills only its own binding", async () => {
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    const [a] = t.fi.accept(binding("b-A"), "m1", [{ key: "ka", name: "a.png" }], { seq: 1 });
    const [b] = t.fi.accept(binding("b-B"), "m1", [{ key: "kb", name: "b.png" }], { seq: 1 });
    await Promise.resolve();
    const [ca, cb] = pending;
    expect(ca).toMatchObject({ bindingRef: "ref-b-A", key: "ka" });
    expect(cb).toMatchObject({ bindingRef: "ref-b-B", key: "kb" });
    expect(ca!.saveRef).not.toBe(cb!.saveRef);

    // A's ref fills A's folder only, whatever binding the plugin is busy with.
    const slot = t.fi.saveSlot(PID, ca!.saveRef) as PluginFetchSaveSlot;
    expect(slot).toMatchObject({ bindingId: "b-A", channelId: "chat" });
    // One use.
    expect(t.fi.saveSlot(PID, ca!.saveRef)).toBe("save_used");
    slot.write(PNG);
    expect(t.files("b-A")).toHaveLength(1);
    expect(t.files("b-B")).toEqual([]);
    slot.done(PNG.length);
    expect(t.fi.rows("b-A")[0]).toMatchObject({ id: a!.id, state: "ready" });

    // B's ref, 2 min and 1 ms on, is dead.
    t.tick(FL.saveRefTtlMs + 1);
    expect(t.fi.saveSlot(PID, cb!.saveRef)).toBe("save_used");
    expect(t.fi.rows("b-B")[0]).toMatchObject({ id: b!.id, state: "scanning" });
    // An unknown ref is the same answer.
    expect(t.fi.saveSlot(PID, "made-up")).toBe("save_used");
  });
  it("6: a binding turned off before the save answers revoked and fills nothing", async () => {
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    t.fi.accept(binding("b-A"), "m1", [{ key: "ka", name: "a.png" }], { seq: 1 });
    await Promise.resolve();
    t.off.add("b-A");
    expect(t.fi.saveSlot(PID, pending[0]!.saveRef)).toBe("revoked");
    expect(t.files()).toEqual([]);
    t.fi.revoke("b-A");
    expect(t.fi.rows("b-A")[0]).toMatchObject({ state: "failed", code: "revoked" });
  });

  it("lead #8249: a revoke or a stall aborts the slot's signal (the vendor request); a finished slot's never is", async () => {
    vi.useFakeTimers();
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    t.fi.accept(binding("b-A"), "m1", [{ key: "ka", name: "a.png" }, { key: "kb", name: "b.png" }], { seq: 1 });
    t.fi.accept(binding("b-B"), "m1", [{ key: "kc", name: "c.png" }], { seq: 1 });
    await vi.advanceTimersByTimeAsync(0);
    const [sa, sb, sc] = pending.map((c) => t.fi.saveSlot(PID, c.saveRef) as PluginFetchSaveSlot);
    // a is done: its signal stays as it was, even when the binding goes later.
    sa!.write(PNG); sa!.done(PNG.length);
    sb!.write(PNG.subarray(0, 4));
    expect([sa!.signal.aborted, sb!.signal.aborted, sc!.signal.aborted]).toEqual([false, false, false]);
    // Revoke mid-download: b's transfer is cut, B's binding's isn't.
    t.fi.revoke("b-A");
    expect([sa!.signal.aborted, sb!.signal.aborted, sc!.signal.aborted]).toEqual([false, true, false]);
    // A stall (nothing saved in 2 min) cuts c's transfer before the retry.
    await vi.advanceTimersByTimeAsync(FL.stalledMs);
    expect(sc!.signal.aborted).toBe(true);
    expect(t.fi.rows("b-B")[0]).toMatchObject({ state: "scanning" });
  });

  it("7: plugin A's channel.file_get call can't fill binding B's slot", async () => {
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    t.fi.accept(binding("b-A"), "m1", [{ key: "ka", name: "a.png" }], { seq: 1 });
    t.fi.accept(binding("b-B", "other-plugin"), "m1", [{ key: "kb", name: "b.png" }], { seq: 1 });
    await Promise.resolve();
    const refB = pending.find((c) => c.pluginId === "other-plugin")!.saveRef;
    expect(t.fi.saveSlot(PID, refB)).toBe("save_used");
    expect(t.files()).toEqual([]);
    // The refusal didn't burn B's ref for its own plugin.
    expect(t.fi.saveSlot("other-plugin", refB)).toMatchObject({ bindingId: "b-B" });
  });

  it("9: no route or tool reaches a quarantine path", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");
    const allowed = new Set(["domain/channel-files-in.ts", "domain/channel-files-out.ts", "adapters/http/server.ts"]);
    const hits = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /quarantine/i.test(readFileSync(join(src, f), "utf8")))
      .map((f) => relative(src, join(src, f)).split("\\").join("/"));
    expect(hits).toContain("domain/channel-files-in.ts");
    expect(hits.filter((f) => !allowed.has(f))).toEqual([]);
    // What the owner and the turn see carries no path and no plugin key.
    const t = setup({ content: { "vendor-key-1": ZIP } });
    t.fi.accept(binding("b-A"), "m1", [{ key: "vendor-key-1", name: "a.zip" }], { seq: 1 });
    return until(t.fi, t.fi.rows("b-A").map((r) => r.id)).then((rows) => {
      const shown = JSON.stringify(rows);
      expect(shown).not.toContain(t.q);
      expect(shown).not.toContain("vendor-key-1");
      expect(t.audit.join("\n")).not.toContain("vendor-key-1");
    });
  });

  it("10: a redelivered message with the same file key downloads once", async () => {
    const t = setup({ content: { k1: PNG } });
    const [first] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.png" }], { seq: 1 });
    // Again while it is downloading, and again once it is in.
    const [again] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.png" }], { seq: 1 });
    await until(t.fi, [first!.id]);
    const [late] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.png" }], { seq: 1 });
    expect([again!.id, late!.id]).toEqual([first!.id, first!.id]);
    expect(late).toMatchObject({ state: "ready" });
    expect(t.calls).toHaveLength(1);
    expect(t.stored).toHaveLength(1);
    // The same key on another message, or in another binding, is its own file.
    t.fi.accept(binding("b-A"), "m2", [{ key: "k1", name: "a.png" }], { seq: 2 });
    t.fi.accept(binding("b-B"), "m1", [{ key: "k1", name: "a.png" }], { seq: 1 });
    expect(t.calls).toHaveLength(3);
  });

  it("§4.2: files off, the per-binding queue and an error answer's one retry", async () => {
    vi.useFakeTimers();
    const off = setup({ settings: undefined });
    expect(off.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.png" }], { seq: 1 })[0]).toMatchObject({ state: "blocked", code: "files_off" });
    expect(off.calls).toEqual([]);

    const t = setup({ serve: async () => ({ error: { code: "gone" } }) });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.png" }], { seq: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(FL.retryAfterMs - 1);
    expect(t.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]!.saveRef).not.toBe(t.calls[0]!.saveRef);
    expect(t.fi.rows("b-A")[0]).toMatchObject({ id: row!.id, state: "failed", code: "fetch_failed" });
  });

  it("§3.2: at most 4 downloads run per install", async () => {
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    const many = Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, name: `f${i}.png` }));
    t.fi.accept(binding("b-A"), "m1", many, { seq: 1 });
    await Promise.resolve();
    expect(pending).toHaveLength(FL.downloadsPerInstall);
    const s = t.fi.saveSlot(PID, pending[0]!.saveRef) as PluginFetchSaveSlot;
    s.write(PNG); s.done(PNG.length);
    await Promise.resolve();
    expect(pending).toHaveLength(FL.downloadsPerInstall + 1);
  });

  it("§3.2: file 20 pending on a binding is taken, file 21 is blocked busy, and one settling makes room again", async () => {
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    const twenty = Array.from({ length: FL.pendingPerBinding }, (_, i) => ({ key: `k${i}`, name: `f${i}.png` }));
    const rows = t.fi.accept(binding("b-A"), "m1", twenty, { seq: 1 });
    expect(rows.map((r) => r.state)).toEqual(Array(FL.pendingPerBinding).fill("scanning"));
    const [busy] = t.fi.accept(binding("b-A"), "m2", [{ key: "k20", name: "f20.png" }], { seq: 2 });
    expect(busy).toMatchObject({ state: "blocked", code: "busy", tainted: true });
    expect(t.audit).toContain(`channel.file_in ${PID} b-A ${busy!.id} 0 - blocked busy`);
    // Another binding has its own 20.
    const [other] = t.fi.accept(binding("b-B"), "m1", [{ key: "k0", name: "f0.png" }], { seq: 1 });
    expect(other!.state).toBe("scanning");
    await Promise.resolve();
    const s = t.fi.saveSlot(PID, pending[0]!.saveRef) as PluginFetchSaveSlot;
    s.write(PNG); s.done(PNG.length);
    const [next] = t.fi.accept(binding("b-A"), "m3", [{ key: "k21", name: "f21.png" }], { seq: 3 });
    expect(next!.state).toBe("scanning");
  });
});

describe("d1794 §5 turn wait", () => {
  it("turn wait: a file still scanning at 60 s is noted 'still being checked'; one that settles first ends the wait early", async () => {
    vi.useFakeTimers();
    const pending: FileGet[] = [];
    const t = setup({ serve: async (_fi, c) => { pending.push(c); return new Promise(() => {}); } });
    const [slow, fast] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "slow.png" }, { key: "k2", name: "fast.png" }], { seq: 1 });
    await vi.advanceTimersByTimeAsync(0);

    // Only the fast one in the wait: it settles at 1 s and the wait ends then, well before 60 s.
    let early: Awaited<ReturnType<ChannelFilesIn["waitFor"]>> | undefined;
    void t.fi.waitFor([fast!.id]).then((r) => { early = r; });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(early).toBeUndefined();
    const s = t.fi.saveSlot(PID, pending[1]!.saveRef) as PluginFetchSaveSlot;
    s.write(PNG); s.done(PNG.length);
    await vi.advanceTimersByTimeAsync(0);
    expect(early?.map((r) => r.state)).toEqual(["ready"]);
    expect(turnNote(early![0]!)).toBeUndefined();

    // Both in the wait: it runs the full 60 s and the slow one is still being checked.
    let late: Awaited<ReturnType<ChannelFilesIn["waitFor"]>> | undefined;
    void t.fi.waitFor([slow!.id, fast!.id]).then((r) => { late = r; });
    await vi.advanceTimersByTimeAsync(FL.turnWaitMs - 1);
    expect(late).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(late?.map((r) => r.state)).toEqual(["scanning", "ready"]);
    expect(late!.map(turnNote)).toEqual(["slow.png: still being checked", undefined]);
  });
});

// §3.1: what `channel.deliver` refuses about `files[]`, and that it hands a new line's files (only) to channel-files-in.
describe("d1794 §3.1 channel.deliver files[]", () => {
  const entries: PluginChatChannelEntry[] = [{ id: "plain", label: "Plain" }];
  const grants: PluginGrants = { ports: { channels: entries } as PluginGrants["ports"], net: [], secrets: [], people: [] };
  function deliverSetup() {
    const dir = tmp("orcie-1794dl-");
    const store = openSqliteChannels(dir, "w1");
    closers.push(() => store.close());
    const posts: GuestPost[] = [];
    const handed: Array<{ bid: string; key: string; files: unknown[]; seq: number; senderLabel?: string }> = [];
    const checked: string[] = [];
    const woken: Array<Promise<unknown> | undefined> = [];
    let filesWait: Promise<unknown> | undefined;
    let seq = 0;
    const ch = createPluginChatChannels({
      store, serverKey: () => Buffer.alloc(32, 7), audit: () => {}, now: () => Date.UTC(2026, 11, 1, 12),
      pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true,
      checkText: (text) => { checked.push(text); return text.includes("sk-live-") ? "holds_secret" : undefined; },
      postGuest: (p) => { posts.push(p); seq += 1; return { seq, threadSeq: seq, ...(p.holdWake ? { wake: (a?: Promise<unknown>) => { woken.push(a); } } : {}) }; },
      callPlugin: async () => ({}), markChannelRemoved: () => {},
      pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
      filesIn: (b, key, files, posted) => { handed.push({ bid: b.bindingId, key, files: [...files], seq: posted.seq, senderLabel: posted.senderLabel }); return filesWait; },
    });
    const ctx: PluginChannelsCtx = { pluginId: "acme", installId: "inst-1", grants, name: "Acme", registered: new Set(["plain"]), running: true, threadRef: () => "ref" };
    ch.setTenants("acme", ["T1"], "owner");
    ch.create("acme", { channelId: "plain", grant: "discuss", senders: "all", groupLabel: "#G1", conversationId: "c-a", agentId: "ag-1", tenant: "T1", group: "G1" }, "owner");
    const deliver = (o: Record<string, unknown>) => ch.call(ctx, "channel.deliver", {
      channel: "plain", tenant: "T1", group: "G1", event: "ev1", message: "m1", sender: { id: "U1", name: "Ann" }, text: "hello", mention: false, ...o,
    });
    const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code; } };
    return { deliver, code, posts, handed, checked, woken, setWait: (p: Promise<unknown> | undefined) => { filesWait = p; } };
  }
  const file = (i: number) => ({ key: `k${i}`, name: `f${i}.png`, size: 10, contentType: "image/png" });

  it("§5 turn wait: a line with files is posted with its wake held, and woken after the files' wait; one without wakes at once", async () => {
    const t = deliverSetup();
    const wait = new Promise<void>(() => {});
    t.setWait(wait);
    expect(await t.code(t.deliver({ files: [file(1)] }))).toBe("ok");
    expect(t.posts[0]!.holdWake).toBe(true);
    expect(t.woken).toEqual([wait]);
    expect(t.woken[0]).toBe(wait);
    expect(await t.code(t.deliver({ event: "e2", message: "m2" }))).toBe("ok");
    expect(t.posts[1]!.holdWake).toBeUndefined();
    expect(t.woken).toHaveLength(1);
  });

  it("§5 heldWake: wakes once, only after the wait settles (resolved or rejected), or at once without one", async () => {
    let n = 0;
    let open!: () => void;
    heldWake(() => { n++; })(new Promise<void>((r) => { open = r; }));
    await Promise.resolve();
    expect(n).toBe(0);
    open(); await new Promise((r) => setTimeout(r, 0));
    expect(n).toBe(1);
    let m = 0;
    heldWake(() => { m++; })(Promise.reject(new Error("x")));
    await new Promise((r) => setTimeout(r, 0));
    expect(m).toBe(1);
    let k = 0;
    const w = heldWake(() => { k++; });
    w(); w();
    expect(k).toBe(1);
  });

  it("refuses more than 10 files with too_many_files and a malformed list or entry with bad_file", async () => {
    const t = deliverSetup();
    expect(await t.code(t.deliver({ files: Array.from({ length: FL.filesPerMessage + 1 }, (_, i) => file(i)) }))).toBe("too_many_files");
    for (const [i, files] of [
      "nope", { key: "k" }, [{ name: "a.png" }], [{ key: "", name: "a.png" }], [{ key: "x".repeat(FL.keyChars + 1), name: "a.png" }],
      [{ key: "k", name: 7 }], [{ key: "k", name: "a.png", size: -1 }], [{ key: "k", name: "a.png", contentType: 3 }], [null],
    ].entries()) expect(await t.code(t.deliver({ event: `e${i}`, message: `m${i}`, files }))).toBe("bad_file");
    expect(t.posts).toEqual([]);
    expect(t.handed).toEqual([]);
    // Exactly 10, with a 512-character key, is fine.
    expect(await t.code(t.deliver({ files: [...Array.from({ length: FL.filesPerMessage - 1 }, (_, i) => file(i)), { key: "x".repeat(FL.keyChars), name: "z.png" }] }))).toBe("ok");
    expect(t.handed[0]!.files).toHaveLength(FL.filesPerMessage);
  });

  it("a files-only message isn't empty; no text and no files still is", async () => {
    const t = deliverSetup();
    expect(await t.code(t.deliver({ text: "", files: [file(1)] }))).toBe("ok");
    expect(t.handed).toEqual([{ bid: expect.any(String), key: expect.any(String), files: [file(1)], seq: 1, senderLabel: t.posts[0]!.senderName }]);
    expect(t.posts[0]!.senderName).toContain("Ann");
    expect(await t.code(t.deliver({ event: "e2", message: "m2", text: "", files: [] }))).toBe("empty");
  });

  it("a secret in a file name is holds_secret, and a duplicate hands its files over only once", async () => {
    const t = deliverSetup();
    expect(await t.code(t.deliver({ files: [{ key: "k", name: "sk-live-abc.png" }] }))).toBe("holds_secret");
    expect(t.checked.at(-1)).toContain("sk-live-abc.png");
    expect(t.posts).toEqual([]);
    expect(await t.code(t.deliver({ event: "e3", message: "m3", files: [file(1)] }))).toBe("ok");
    expect(await t.code(t.deliver({ event: "e3", message: "m3", files: [file(1)] }))).toBe("ok");
    expect(t.posts).toHaveLength(1);
    expect(t.handed).toHaveLength(1);
  });
});
