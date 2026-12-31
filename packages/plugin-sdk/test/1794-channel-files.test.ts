// #1794 slice 4 [automapal-orcie-be-3]: channel files in the SDK and harness (docs/design/d1794-channel-files.md §3, §6, §10):
// deliver with `files`, `channel.file_get` with `orcie.channel.saveFile`, reply files with `uploadFile` / `filePart`, and the same
// harness path run against two fake plugins shaped unlike each other (a multipart one here and the shipped `chat-relay-two`).
// Both vendors are made up; no vendor code lives in main.
import { describe, expect, it } from "vitest";
import {
  PLUGIN_CHANNEL_FILE_LIMITS, PluginError, RELAY_TWO, chatRelayTwo, chatRelayTwoGrants, definePlugin, pluginHarness, relayTwoVendor,
  type ChannelDefinition, type ChannelFileGet, type ChannelReply, type HarnessOptions, type HarnessReplyFile, type RelayTwoEvent,
} from "../src/index.js";

const T0 = Date.UTC(2026, 11, 31, 12, 0, 0);
const SECRET = "canary-3b7d-files-secret";
const CHAT = "https://api.chat.example";
const png: HarnessReplyFile = { name: "chart.png", contentType: "image/png", body: "\x89PNG-bytes" };
const csv: HarnessReplyFile = { name: "rows.csv", contentType: "text/csv", body: "a,b\n1,2\n" };

/** A chat-bridge-shaped plugin: one multipart POST per reply file, files fetched from `api.chat.example/files/<key>`. */
function multipartBridge(over: Partial<ChannelDefinition> = {}) {
  const seen: { replies: ChannelReply[]; gets: ChannelFileGet[] } = { replies: [], gets: [] };
  const plugin = definePlugin({
    channels: {
      groups: {
        onReply: async (msg) => { seen.replies.push(msg); },
        onReplyFile: async (file, msg, orcie) => {
          const r = await orcie.fetch({ url: `${CHAT}/upload`, method: "POST", multipart: [{ name: "chat", value: msg.group }, orcie.channel.filePart("file", file)] });
          if (r.status !== 200) throw new PluginError("vendor_down");
        },
        onFileGet: async (req, orcie) => {
          seen.gets.push(req);
          await orcie.channel.saveFile(req.saveRef, { url: `${CHAT}/files/${encodeURIComponent(req.key)}` });
        },
        ...over,
      },
    },
  });
  return { plugin, seen };
}

const grants = (files: { in: boolean; out: boolean; maxBytes: number } | null = { in: true, out: true, maxBytes: 1024 }): HarnessOptions["grants"] => ({
  ports: { channels: [{ id: "groups", label: "Chat groups", ...(files !== null ? { files } : {}) }] },
  net: ["api.chat.example"],
});

async function started(b = multipartBridge(), over: Partial<HarnessOptions> = {}) {
  let now = T0;
  const h = pluginHarness(b.plugin, { pluginId: "chat-bridge", grants: grants(), tenants: ["acme"], secrets: { INSTALL_TOKEN: SECRET }, now: () => now, ...over });
  await h.start();
  const row = h.bind({ channel: "groups", tenant: "acme", group: "g-1" });
  return { h, seen: b.seen, row, tick: (ms: number) => { now += ms; } };
}

const deliverOf = (over: Record<string, unknown> = {}) => ({
  channel: "groups", tenant: "acme", group: "g-1", event: "e-1", message: "m-1", sender: { id: "u-1", name: "Ann" }, text: "here", mention: true, ...over,
});

describe("§3.1 channel.deliver with files", () => {
  it("delivers files with no text, and keeps them on the delivery", async () => {
    const { h } = await started();
    await expect(h.asPlugin("channel.deliver", deliverOf({ text: "", files: [{ key: "k-1", name: "a.pdf", size: 10, contentType: "application/pdf" }] }))).resolves.toMatchObject({ seq: 1 });
    expect(h.deliveries.at(-1)?.files).toEqual([{ key: "k-1", name: "a.pdf", size: 10, contentType: "application/pdf" }]);
    await expect(h.asPlugin("channel.deliver", deliverOf({ event: "e-2", message: "m-2", text: " " }))).rejects.toMatchObject({ code: "empty" });
  });

  it("refuses files on an entry without `files`, too many, a bad key and a name that holds a secret", async () => {
    const off = await started(multipartBridge(), { grants: grants(null) });
    await expect(off.h.asPlugin("channel.deliver", deliverOf({ files: [{ key: "k", name: "a" }] }))).rejects.toMatchObject({ code: "files_off" });
    const { h } = await started();
    const many = Array.from({ length: PLUGIN_CHANNEL_FILE_LIMITS.filesPerMessage + 1 }, (_, i) => ({ key: `k-${i}`, name: "a" }));
    await expect(h.asPlugin("channel.deliver", deliverOf({ files: many }))).rejects.toMatchObject({ code: "too_many_files" });
    await expect(h.asPlugin("channel.deliver", deliverOf({ files: [{ key: "", name: "a" }] }))).rejects.toMatchObject({ code: "bad_file" });
    await expect(h.asPlugin("channel.deliver", deliverOf({ files: [{ key: "k".repeat(PLUGIN_CHANNEL_FILE_LIMITS.keyChars + 1), name: "a" }] }))).rejects.toMatchObject({ code: "bad_file" });
    await expect(h.asPlugin("channel.deliver", deliverOf({ files: [{ key: "k", name: `x-${SECRET}.txt` }] }))).rejects.toMatchObject({ code: "holds_secret" });
    expect(h.deliveries).toHaveLength(0);
  });

  it("checks the same shape in the SDK before it sends", async () => {
    let orcieRef: Parameters<NonNullable<ChannelDefinition["onFileGet"]>>[1] | undefined;
    const b = multipartBridge({ onFileGet: async (_req, orcie) => { orcieRef = orcie; } });
    const { h, row } = await started(b);
    await h.fileGet(row.bindingRef, "k");
    if (orcieRef === undefined) throw new Error("no orcie");
    const send = (over: Record<string, unknown>) => orcieRef!.channel.deliver(deliverOf(over) as never);
    await expect(send({ files: Array.from({ length: 11 }, () => ({ key: "k", name: "a" })) })).rejects.toMatchObject({ code: "too_many_files" });
    await expect(send({ files: "nope" })).rejects.toMatchObject({ code: "too_many_files" });
    await expect(send({ files: [{ key: 7, name: "a" }] })).rejects.toMatchObject({ code: "bad_file" });
    await expect(send({ text: "", files: [] })).rejects.toMatchObject({ code: "empty" });
    expect(h.fetches).toHaveLength(0);
  });
});

describe("§3.2 channel.file_get and orcie.channel.saveFile", () => {
  it("fills the slot once: the bytes land in the host, the plugin gets only size and headers", async () => {
    const { h, seen, row } = await started(multipartBridge(), {
      fetch: (req) => ({ status: 200, headers: { "Content-Type": "application/pdf" }, body: req.url.endsWith("/files/k%2F1") ? "%PDF-1" : "" }),
    });
    const r = await h.fileGet(row.bindingRef, "k/1");
    expect(r).toMatchObject({ ok: true, saveRef: expect.stringMatching(/^sv_/) });
    expect(seen.gets[0]).toMatchObject({ bindingRef: row.bindingRef, channel: "groups", key: "k/1", saveRef: r.saveRef });
    expect(h.saved).toEqual([{ bindingRef: row.bindingRef, key: "k/1", saveRef: r.saveRef, url: `${CHAT}/files/k%2F1`, status: 200, contentType: "application/pdf", body: "%PDF-1", size: 6 }]);
    expect(h.fetches.at(-1)).toMatchObject({ saveTo: r.saveRef, method: "GET" });
    await expect(h.asPlugin("fetch", { url: `${CHAT}/files/x`, method: "GET", saveTo: r.saveRef })).rejects.toMatchObject({ code: "save_used" });
  });

  it("answers file_scope for an unknown or expired slot, too_large over the entry's maxBytes, revoked after revoke", async () => {
    const { h, row } = await started(multipartBridge(), { fetch: () => ({ status: 200, headers: {}, body: "x".repeat(2000) }) });
    await expect(h.asPlugin("fetch", { url: `${CHAT}/f`, method: "GET", saveTo: "sv_nope" })).rejects.toMatchObject({ code: "file_scope" });
    expect(await h.fileGet(row.bindingRef, "big")).toMatchObject({ error: { code: "too_large" } });
    expect(h.saved).toHaveLength(0);
    const fresh = await started(multipartBridge({ onFileGet: async () => {} }));
    const r = await fresh.h.fileGet(fresh.row.bindingRef, "k");
    fresh.tick(PLUGIN_CHANNEL_FILE_LIMITS.saveRefTtlMs + 1);
    await expect(fresh.h.asPlugin("fetch", { url: `${CHAT}/f`, method: "GET", saveTo: r.saveRef })).rejects.toMatchObject({ code: "file_scope" });
    const r2 = await fresh.h.fileGet(fresh.row.bindingRef, "k");
    await fresh.h.revoke(fresh.row.bindingRef);
    await expect(fresh.h.asPlugin("fetch", { url: `${CHAT}/f`, method: "GET", saveTo: r2.saveRef })).rejects.toMatchObject({ code: "revoked" });
  });

  it("throws fetch_failed on a vendor error, passes a plugin's own code and hides any other throw", async () => {
    const vendorDown = await started(multipartBridge(), { fetch: () => ({ status: 404, headers: {}, body: "" }) });
    expect(await vendorDown.h.fileGet(vendorDown.row.bindingRef, "k")).toMatchObject({ error: { code: "fetch_failed" } });
    const own = await started(multipartBridge({ onFileGet: async () => { throw new PluginError("bad_key"); } }));
    expect(await own.h.fileGet(own.row.bindingRef, "k")).toMatchObject({ error: { code: "bad_key" } });
    const crash = await started(multipartBridge({ onFileGet: async () => { throw new Error(`leaky ${SECRET}`); } }));
    const r = await crash.h.fileGet(crash.row.bindingRef, "k");
    expect(r).toMatchObject({ error: { code: "fetch_failed" } });
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(crash.h.logs.some((l) => /file_get failed/.test(String(l.text)))).toBe(true);
  });

  it("answers files_off when the channel has no onFileGet", async () => {
    const { h, row } = await started(multipartBridge({ onFileGet: undefined }));
    expect(await h.fileGet(row.bindingRef, "k")).toMatchObject({ error: { code: "files_off" } });
  });
});

describe("§6 reply files: onReplyFile, uploadFile and filePart", () => {
  const delivered = async (s: Awaited<ReturnType<typeof started>>) => { await s.h.asPlugin("channel.deliver", deliverOf()); return s; };

  it("sends text first, then each file as a multipart part by ref, and answers per file", async () => {
    const s = await delivered(await started(multipartBridge(), { fetch: () => ({ status: 200, headers: {}, body: "{}" }) }));
    const r = await s.h.reply(s.row.bindingRef, { text: "here you go", files: [png, csv] });
    expect(r).toEqual({ ok: true, files: [{ ok: true }, { ok: true }] });
    expect(s.seen.replies[0]?.files.map((f) => [f.name, f.size, f.contentType])).toEqual([["chart.png", Buffer.byteLength(png.body), "image/png"], ["rows.csv", 8, "text/csv"]]);
    expect(s.h.uploads).toEqual([
      { url: `${CHAT}/upload`, method: "POST", parts: [{ name: "chat", value: "g-1" }, { name: "file", filename: "chart.png", file: png }] },
      { url: `${CHAT}/upload`, method: "POST", parts: [{ name: "chat", value: "g-1" }, { name: "file", filename: "rows.csv", file: csv }] },
    ]);
    // The refs are good only while the reply is out.
    const stale = s.seen.replies[0]?.files[0]?.fileRef;
    await expect(s.h.asPlugin("fetch", { url: `${CHAT}/upload`, method: "PUT", bodyFile: stale })).rejects.toMatchObject({ code: "file_scope" });
  });

  it("answers each file on its own: one failure doesn't stop the text or the next file", async () => {
    let n = 0;
    const s = await delivered(await started(multipartBridge(), { fetch: () => ({ status: n++ === 0 ? 503 : 200, headers: {}, body: "" }) }));
    expect(await s.h.reply(s.row.bindingRef, { text: "two", files: [png, csv] })).toEqual({ ok: true, files: [{ error: "vendor_down" }, { ok: true }] });
    expect(s.seen.replies).toHaveLength(1);
  });

  it("answers files_off without onReplyFile, upload_failed for a crash, and plain ok with no files", async () => {
    const off = await delivered(await started(multipartBridge({ onReplyFile: undefined })));
    expect(await off.h.reply(off.row.bindingRef, { text: "x", files: [png] })).toEqual({ ok: true, files: [{ error: "files_off" }] });
    expect(await off.h.reply(off.row.bindingRef, { text: "x" })).toEqual({ ok: true });
    expect(off.seen.replies.at(-1)?.files).toEqual([]);
    const crash = await delivered(await started(multipartBridge({ onReplyFile: async () => { throw new Error(`leaky ${SECRET}`); } })));
    const r = await crash.h.reply(crash.row.bindingRef, { text: "x", files: [png] });
    expect(r).toEqual({ ok: true, files: [{ error: "upload_failed" }] });
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it("takes onReply's own per-file results, and cleans up ones that aren't a result", async () => {
    const own = await delivered(await started(multipartBridge({
      onReply: async () => ({ files: [{ ok: true }, { error: "too_big_for_vendor" }, { error: "Not A Code!" } as never, "junk" as never] }),
      onReplyFile: async () => { throw new Error("never called"); },
    })));
    expect(await own.h.reply(own.row.bindingRef, { text: "x", files: [png, csv, png, csv] })).toEqual({
      ok: true, files: [{ ok: true }, { error: "too_big_for_vendor" }, { error: "upload_failed" }, { error: "upload_failed" }],
    });
    expect(own.h.uploads).toHaveLength(0);
  });

  it("sends a bodyFile upload by ref and refuses an unknown ref", async () => {
    const s = await delivered(await started(multipartBridge({
      onReplyFile: async (file, _msg, orcie) => { await orcie.channel.uploadFile(file.fileRef, { url: `${CHAT}/put/${file.name}` }); },
    })));
    expect(await s.h.reply(s.row.bindingRef, { text: "x", files: [csv] })).toEqual({ ok: true, files: [{ ok: true }] });
    expect(s.h.uploads).toEqual([{ url: `${CHAT}/put/rows.csv`, method: "PUT", file: csv }]);
    await expect(s.h.asPlugin("fetch", { url: `${CHAT}/up`, method: "POST", multipart: [{ name: "f", fileRef: "fr_nope", filename: "a" }] })).rejects.toMatchObject({ code: "file_scope" });
  });

  it("refuses a non-function onReplyFile or onFileGet at start", () => {
    const onReply = async () => {};
    expect(() => definePlugin({ channels: { groups: { onReply, onReplyFile: "x" as never } } })).toThrow(/onReplyFile/);
    expect(() => definePlugin({ channels: { groups: { onReply, onFileGet: 1 as never } } })).toThrow(/onFileGet/);
  });
});

describe("§10.3 chat-relay-two: a second plugin through the same harness path", () => {
  const TOKEN = "canary-relay-two-token";

  async function relay(maxBytes?: number) {
    const vendor = relayTwoVendor();
    const h = pluginHarness(chatRelayTwo(), { pluginId: RELAY_TWO.pluginId, grants: chatRelayTwoGrants(maxBytes), tenants: ["t-1"], fetch: vendor.fetch, now: () => T0 });
    await h.start();
    const row = h.bind({ channel: RELAY_TWO.channel, tenant: "t-1", group: "r-1", secrets: { [RELAY_TWO.slot]: TOKEN } });
    const post = (ev: Partial<RelayTwoEvent>, token = TOKEN) => h.channelHook(row.hookKey, {
      headers: { [RELAY_TWO.header]: token },
      body: JSON.stringify({ team: "t-1", room: "r-1", id: "m-1", from: { id: "u-1", name: "Bo" }, text: "", ...ev }),
    });
    return { h, vendor, row, post };
  }

  it("delivers a file-only message with its own key format, then fetches the bytes into the host", async () => {
    const { h, vendor, row, post } = await relay();
    const id = vendor.serve(csv);
    expect(await post({ files: [{ id, name: "rows.csv", bytes: 8, mime: "text/csv" }] })).toMatchObject({ status: 200 });
    expect(h.deliveries.at(-1)?.files).toEqual([{ key: `rl2:${id}`, name: "rows.csv", size: 8, contentType: "text/csv" }]);
    expect(await h.fileGet(row.bindingRef, `rl2:${id}`)).toMatchObject({ ok: true });
    expect(h.saved.at(-1)).toMatchObject({ key: `rl2:${id}`, url: `https://${RELAY_TWO.host}/v2/blobs/${id}`, body: csv.body, contentType: "text/csv", size: 8 });
    expect(await h.fileGet(row.bindingRef, "not-mine")).toMatchObject({ error: { code: "bad_key" } });
    expect(await h.fileGet(row.bindingRef, "rl2:missing")).toMatchObject({ error: { code: "fetch_failed" } });
    expect(await post({ id: "m-2" }, "wrong")).toMatchObject({ status: 401 });
  });

  it("refuses a vendor file over the entry's maxBytes", async () => {
    const { h, vendor, row } = await relay(4);
    expect(await h.fileGet(row.bindingRef, `rl2:${vendor.serve(csv)}`)).toMatchObject({ error: { code: "too_large" } });
    expect(h.saved).toHaveLength(0);
  });

  it("replies with one bodyFile PUT per file and answers a failed one on its own", async () => {
    const { h, vendor, row, post } = await relay();
    await post({ text: "make a chart" });
    vendor.failUploads(1);
    expect(await h.reply(row.bindingRef, { text: "done", files: [png, csv] })).toEqual({ ok: true, files: [{ error: "fetch_failed" }, { ok: true }] });
    expect(vendor.messages).toEqual([{ room: "r-1", text: "done", key: expect.any(String) }]);
    expect(vendor.received).toEqual([{ room: "r-1", name: "rows.csv", contentType: "text/csv", body: csv.body }]);
    expect(h.uploads.map((u) => [u.method, u.url, u.file?.name])).toEqual([
      ["PUT", `https://${RELAY_TWO.host}/v2/rooms/r-1/files/chart.png`, "chart.png"],
      ["PUT", `https://${RELAY_TWO.host}/v2/rooms/r-1/files/rows.csv`, "rows.csv"],
    ]);
  });
});
