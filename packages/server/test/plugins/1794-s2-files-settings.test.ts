// #1794 slice 2 [automapal-orcie-be-4]: a binding's file settings (docs/design/d1794-channel-files.md §9, §8): the default view from
// the manifest, the owner's PATCH `files` with its audit codes and refusals, and the column kept across a store reopen.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_CHANNEL_FILE_LIMITS, type PluginChatChannelEntry } from "@orcie/contract";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, filesOf } from "../../src/domain/plugin-chat-channels.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const MB = 1024 * 1024;
const entries: PluginChatChannelEntry[] = [
  { id: "both", label: "Both", files: { in: true, out: true, maxBytes: 50 * MB } },
  { id: "inonly", label: "In only", files: { in: true, out: false, maxBytes: 4 * MB } },
  { id: "plain", label: "Plain" },
];

function setup(dir = mkdtempSync(join(tmpdir(), "orcie-1794fs-")), extra: { filesRevoked?: (bid: string) => void; calls?: Array<[string, unknown]> } = {}) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  let open = true;
  const close = () => { if (open) { open = false; store.close(); } };
  closers.push(close);
  const audit: Array<{ kind: string; detail: string }> = [];
  const ch = createPluginChatChannels({
    store, serverKey: () => Buffer.alloc(32, 7), audit: (kind, detail) => { audit.push({ kind, detail }); }, now: () => Date.UTC(2026, 11, 1),
    pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: () => ({ seq: 1, threadSeq: 1 }), callPlugin: async (_pid: string, method: string, params: unknown) => { extra.calls?.push([method, params]); return {}; }, markChannelRemoved: () => undefined,
    ...(extra.filesRevoked ? { filesRevoked: extra.filesRevoked } : {}),
    pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
  });
  ch.setTenants("acme", ["T1"], "owner");
  const bind = (channelId: string, group = "G1") =>
    ch.create("acme", { channelId, grant: "discuss", senders: "all", groupLabel: `#${group}`, conversationId: "c-1", agentId: "ag-1", tenant: "T1", group }, "owner").binding.bindingId;
  const code = (f: () => unknown) => { try { f(); return "ok"; } catch (e) { return (e as { code?: string }).code; } };
  const lines = () => audit.filter((l) => l.kind === "channel.binding").map((l) => l.detail);
  return { dir, ch, store, bind, code, lines, close };
}

describe("#1794 s2: binding file settings (§9)", () => {
  it("filesOf: in on, out off, 10 MB capped by the manifest, nothing let in", () => {
    expect(filesOf({}, { files: { in: true, out: true, maxBytes: 50 * MB } }))
      .toEqual({ in: true, out: false, maxBytes: PLUGIN_CHANNEL_FILE_LIMITS.bindingBytesDefault, letIn: [] });
    expect(filesOf({}, { files: { in: true, out: false, maxBytes: 4 * MB } })).toEqual({ in: true, out: false, maxBytes: 4 * MB, letIn: [] });
    // A way the manifest lacks stays off, whatever the row says.
    expect(filesOf({ files: { in: true, out: true, maxBytes: 2048, letIn: [] } }, { files: { in: false, out: false, maxBytes: 4 * MB } }))
      .toEqual({ in: false, out: false, maxBytes: 2048, letIn: [] });
    expect(filesOf({}, {})).toBeUndefined();
    expect(filesOf({}, undefined)).toBeUndefined();
  });

  it("the view carries files only when the manifest entry has them", () => {
    const t = setup();
    t.bind("both", "G1");
    t.bind("plain", "G2");
    const [a, b] = t.ch.view("acme").bindings;
    expect(a!.files).toEqual({ in: true, out: false, maxBytes: 10 * MB, letIn: [] });
    expect(b!.files).toBeUndefined();
  });

  it("PATCH files sets each field and audits the §8 codes", () => {
    const t = setup();
    const bid = t.bind("both");
    const v = t.ch.patch("acme", bid, { files: { out: true, maxBytes: 20 * MB, letIn: ["Application/ZIP; x=1", "application/zip"] } }, "owner");
    expect(v.files).toEqual({ in: true, out: true, maxBytes: 20 * MB, letIn: ["application/zip"] });
    const w = t.ch.patch("acme", bid, { files: { in: false, letIn: [] } }, "owner");
    expect(w.files).toEqual({ in: false, out: true, maxBytes: 20 * MB, letIn: [] });
    // No change, no line.
    t.ch.patch("acme", bid, { files: { in: false } }, "owner");
    expect(t.lines()).toEqual([
      `acme ${bid} created by owner`,
      `acme ${bid} files_out on file_cap ${20 * MB} types application/zip by owner`,
      `acme ${bid} files_in off types none by owner`,
    ]);
  });

  it("refuses a way the manifest lacks, a cap out of range, a non-held type, an unknown key, and files on a plain entry", () => {
    const t = setup();
    const bid = t.bind("inonly", "G1");
    const plain = t.bind("plain", "G2");
    const p = (id: string, files: unknown) => t.code(() => t.ch.patch("acme", id, { files }, "owner"));
    expect(p(bid, { out: true })).toBe("bad_params");
    expect(p(bid, { in: "yes" })).toBe("bad_params");
    expect(p(bid, { maxBytes: 1023 })).toBe("bad_params");
    expect(p(bid, { maxBytes: 4 * MB + 1 })).toBe("bad_params");
    expect(p(bid, { maxBytes: 1.5 * 1024 + 0.5 })).toBe("bad_params");
    expect(p(bid, { letIn: ["application/x-msdownload"] })).toBe("bad_params");
    expect(p(bid, { letIn: ["image/png"] })).toBe("bad_params");
    expect(p(bid, { letIn: "application/zip" })).toBe("bad_params");
    expect(p(bid, { scan: false })).toBe("bad_params");
    expect(p(bid, "on")).toBe("bad_params");
    expect(p(plain, { in: true })).toBe("bad_params");
    // Nothing was stored and nothing audited past the creates.
    expect(t.ch.view("acme").bindings.find((b) => b.bindingId === bid)!.files).toEqual({ in: true, out: false, maxBytes: 4 * MB, letIn: [] });
    expect(t.lines()).toHaveLength(2);
    expect(p(bid, { maxBytes: 1024, letIn: ["application/gzip"] })).toBe("ok");
  });

  it("the settings survive a store reopen", () => {
    const t = setup();
    const bid = t.bind("both");
    t.ch.patch("acme", bid, { files: { out: true, maxBytes: 2048, letIn: ["application/gzip"] } }, "owner");
    t.close();
    const u = setup(t.dir);
    expect(u.store.byId(bid)?.files).toEqual({ in: true, out: true, maxBytes: 2048, letIn: ["application/gzip"] });
    expect(u.ch.view("acme").bindings[0]!.files).toEqual({ in: true, out: true, maxBytes: 2048, letIn: ["application/gzip"] });
  });

  it("refOf is the handle the plugin gets, filesOfBinding and manifestFiles read the approved entry, and a revoke drops the held files", async () => {
    const revoked: string[] = [];
    const calls: Array<[string, unknown]> = [];
    const t = setup(undefined, { filesRevoked: (bid) => { revoked.push(bid); throw new Error("disk"); }, calls });
    const bid = t.bind("inonly", "G1");
    const plain = t.bind("plain", "G2");
    const row = t.store.byId(bid)!;
    const ref = t.ch.refOf(row);
    expect(ref).toMatch(/\S{16,}/);
    expect(t.ch.refOf(t.store.byId(plain)!)).not.toBe(ref);
    expect(t.ch.filesOfBinding(row)).toEqual({ in: true, out: false, maxBytes: 4 * MB, letIn: [] });
    expect(t.ch.filesOfBinding(t.store.byId(plain)!)).toBeUndefined();
    expect(t.ch.manifestFiles("acme", "both")).toEqual({ in: true, out: true, maxBytes: 50 * MB });
    expect(t.ch.manifestFiles("acme", "plain")).toBeUndefined();
    expect(t.ch.manifestFiles("other", "both")).toBeUndefined();
    // A throwing hook does not stop the revoke; the plugin is told with the same handle.
    await t.ch.revoke("acme", bid, "owner");
    expect(revoked).toEqual([bid]);
    expect(calls).toContainEqual(["channel.unbound", { bindingRef: ref }]);
    expect(t.store.byId(bid)?.state).toBe("revoked");
    await t.ch.revoke("acme", bid, "owner");
    expect(revoked).toEqual([bid]);
  });
});
