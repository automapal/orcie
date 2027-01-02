// Q170 (#84) [automapal-orcie-be-2]: in-progress bytes count against the stored caps. The owner's HTTP upload, the agent file
// tools and the room-files peer fetch all reserve through uploadBudget (files.ts) and are covered in test/files. This file covers
// the one path that didn't: guest files coming in on a chat channel (channel-files-in.ts). Their 1 GB check ran only at accept,
// on the claimed size, and ignored files still being checked; the bytes were then stored with no check against either cap.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_CHANNEL_FILE_LIMITS as FL } from "@orcie/contract";
import { uploadBudget } from "../../src/domain/files.js";
import { createChannelFilesIn, releaseHeld, type ChannelFilesIn, type ChannelFilesInDeps } from "../../src/domain/channel-files-in.js";
import type { ChannelBindingRow } from "../../src/ports.js";

const PDF = new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n1 0 obj\n");
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 1, 2, 3, 4]);
const MB = 1024 * 1024;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const binding = (bindingId: string): ChannelBindingRow => ({
  bindingId, pluginId: "acme-chat", channelId: "chat", groupLabel: "#g", conversationId: `c-${bindingId}`, agentId: "ag-1",
  grant: "discuss", senders: "all", state: "on", createdBy: "owner",
} as ChannelBindingRow);

/** A channel-files-in with a fake plugin that saves each key's bytes, and a fake store whose size the test sets. */
function setup(o: { content?: Record<string, Uint8Array>; hold?: boolean; stored?: number; extra?: Partial<ChannelFilesInDeps> } = {}) {
  const q = join(mkdtempSync(join(tmpdir(), "orcie-q170-")), "quarantine");
  dirs.push(join(q, ".."));
  const stored: Array<{ name: string; bytes: Buffer }> = [];
  const disk = { bytes: o.stored ?? 0 };
  let n = 0;
  const fi: ChannelFilesIn = createChannelFilesIn({
    settings: () => ({ in: true, maxBytes: FL.bindingBytesDefault, letIn: [] }),
    manifestIn: () => true,
    bindingRef: (b) => `ref-${b.bindingId}`,
    fileGet: async (pluginId, c) => {
      await Promise.resolve();
      const s = fi.saveSlot(pluginId, c.saveRef);
      if (typeof s === "string") return { error: s };
      const b = o.content?.[c.key];
      if (!b) return {}; // never saves: the file stays scanning
      s.write(b);
      s.done(b.length);
      return {};
    },
    store: (f) => { stored.push({ name: f.name, bytes: f.bytes }); disk.bytes += f.bytes.length; return `file-${stored.length}`; },
    on: () => true,
    audit: () => {},
    now: () => Date.UTC(2026, 11, 1, 12),
    quarantineDir: q,
    storedBytes: () => disk.bytes,
    random: () => `r${++n}`,
    ...o.extra,
  });
  const files = () => { try { return readdirSync(q, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()); } catch { return []; } };
  return { fi, stored, disk, files };
}

describe("Q170 #84: inbound chat files reserve their bytes against the stored caps", () => {
  it("files still being checked count against the 1 GB cap at accept: two that only fit one at a time aren't both taken", () => {
    const t = setup({ stored: FL.storedBytes - 3 * MB });
    const rows = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.pdf", size: 2 * MB }, { key: "k2", name: "b.pdf", size: 2 * MB }], { seq: 1 });
    expect(rows.map((r) => [r.state, r.code])).toEqual([["scanning", undefined], ["blocked", "quota"]]);
  });

  it("a file that claimed no size is checked on its real size before it is stored", async () => {
    const t = setup({ content: { k1: PDF }, stored: FL.storedBytes - 5 });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.pdf" }], { seq: 1 });
    const [done] = await t.fi.waitFor([row!.id], 5_000);
    expect(done).toMatchObject({ state: "blocked", code: "quota", size: PDF.length });
    expect(t.stored).toEqual([]);
    expect(t.files()).toEqual([]);
  });

  it("a held file let in once the store is full stays held, and the owner is told the store is full (507 disk_quota)", async () => {
    const t = setup({ content: { k1: ZIP } });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "logs.zip", size: ZIP.length }], { seq: 1 });
    expect((await t.fi.waitFor([row!.id], 5_000))[0]).toMatchObject({ state: "held" });
    t.disk.bytes = FL.storedBytes; // other files filled the store while it was held
    expect(releaseHeld(t.fi, "b-A", row!.id, "let_in", "owner")).toEqual({ ok: false, status: 507, code: "disk_quota" });
    expect(t.stored).toEqual([]);
    expect(t.fi.rows("b-A")[0]).toMatchObject({ state: "held" });
    expect(t.files()).toHaveLength(1);
    // Room again: the same file lets in.
    t.disk.bytes = 0;
    expect(releaseHeld(t.fi, "b-A", row!.id, "let_in", "owner")).toMatchObject({ ok: true, attachment: { state: "ready", fileId: "file-1" } });
  });

  it("a stored inbound file takes its bytes from the instance budget, so an owner's upload in progress counts", async () => {
    const budget = uploadBudget(1000, () => 0);
    const upload = budget.start();
    expect(upload.take(1000 - PDF.length + 1)).toBe(true); // an HTTP upload still streaming
    const t = setup({ content: { k1: PDF }, extra: { budget: () => budget.start() } });
    const [row] = t.fi.accept(binding("b-A"), "m1", [{ key: "k1", name: "a.pdf", size: PDF.length }], { seq: 1 });
    expect((await t.fi.waitFor([row!.id], 5_000))[0]).toMatchObject({ state: "blocked", code: "quota" });
    expect(t.stored).toEqual([]);
    // The upload ends: the next file fits, and its claim is given back once it is stored.
    upload.release();
    const [row2] = t.fi.accept(binding("b-A"), "m2", [{ key: "k1", name: "a.pdf", size: PDF.length }], { seq: 2 });
    expect((await t.fi.waitFor([row2!.id], 5_000))[0]).toMatchObject({ state: "ready" });
    expect(budget.inProgress()).toBe(0);
  });
});
