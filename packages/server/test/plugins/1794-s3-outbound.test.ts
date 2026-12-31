// #1794 slice 3 [automapal-orcie-be]: files from the bound room to the group, and the revoke cut (docs/design/d1794-channel-files.md
// §6.1, §6.2, §7, acceptance §10.3). The domain runs on fake stores and a fake plugin host; the fetch tests on a fake request.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_CHANNEL_FILE_LIMITS as FL } from "@orcie/contract";
import { createChannelReplies, type ChannelReplyRequest, type ChannelReplyResult } from "../../src/domain/channel-replies.js";
import { createChannelFilesOut, type ChannelFilesView } from "../../src/domain/channel-files-out.js";
import { createPluginFetch, PluginFetchError, type PluginFetchOptions } from "../../src/adapters/plugin-fetch.js";
import type { AuditEvent, ChannelBindingRow, StoredFile } from "../../src/ports.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(o: { view?: Partial<ChannelFilesView> | null; manifestOut?: boolean; secret?: RegExp; answer?: (req: ChannelReplyRequest) => ChannelReplyResult; hold?: boolean } = {}) {
  const clock = { now: 1_000_000 };
  const rows = new Map<string, ChannelBindingRow>();
  const routes = new Map<string, { group: string; lastMessage: string }>();
  const add = (bindingId: string, extra: Partial<ChannelBindingRow> = {}) => rows.set(bindingId, {
    bindingId, pluginId: "p1", channelId: "chat", groupLabel: "Sales", conversationId: "c1", agentId: "a1", grant: "discuss",
    senders: "all", state: "on", createdBy: "owner", createdAt: 0, hasHookKey: false, tenant: "T", group: "G", ...extra,
  } as ChannelBindingRow);
  const channels = {
    get: (pluginId: string, bindingId: string) => { const r = rows.get(bindingId); return r && r.pluginId === pluginId ? r : undefined; },
    list: (pluginId: string) => [...rows.values()].filter((r) => r.pluginId === pluginId),
    inConversation: (cid: string) => [...rows.values()].filter((r) => r.conversationId === cid),
    revoke: (bindingId: string, by: string, at: number) => {
      const r = rows.get(bindingId);
      if (!r || r.state === "revoked") return false;
      rows.set(bindingId, { ...r, state: "revoked", revokedBy: by, revokedAt: at });
      return true;
    },
    route: (bindingId: string, threadSeq: number) => routes.get(`${bindingId}/${threadSeq}`),
  };
  const files = new Map<string, StoredFile>();
  const bytes = new Map<string, Buffer>();
  const put = (id: string, f: Partial<StoredFile> & { body?: string } = {}) => {
    const body = Buffer.from(f.body ?? "png-bytes");
    files.set(id, { id, conversationId: "c1", name: `${id}.png`, contentType: "image/png", size: body.byteLength, createdAt: "", messageSeq: 12, ...f } as StoredFile);
    bytes.set(id, body);
  };
  const quarantine = mkdtempSync(join(tmpdir(), "q1794-"));
  dirs.push(quarantine);
  let n = 0;
  const reads: string[] = [];
  const filesOut = createChannelFilesOut({
    settings: () => o.view === null ? undefined : { in: true, out: true, maxBytes: 0, letIn: [], ...o.view },
    manifestOut: () => o.manifestOut ?? true,
    file: (id) => files.get(id),
    read: (id) => { reads.push(id); return bytes.get(id); },
    holdsSecret: (_a, t) => (o.secret ?? /sk-live-[a-z0-9]+/).test(t),
    on: (pid, bid) => channels.get(pid, bid)?.state === "on",
    now: () => clock.now,
    quarantineDir: quarantine,
    random: () => `ref${++n}`,
  });
  const calls: Array<{ req: ChannelReplyRequest; done: (a: ChannelReplyResult) => void }> = [];
  const host = {
    channelReply: (_p: string, req: ChannelReplyRequest) => new Promise<ChannelReplyResult>((done) => {
      calls.push({ req, done });
      if (!o.hold) done(o.answer ? o.answer(req) : { ok: true, files: (req.files ?? []).map(() => ({ ok: true as const })) });
    }),
    channelUnbound: () => undefined,
  };
  const audit: Array<{ kind: string; detail?: string }> = [];
  const fileMarks: Array<{ seq: number; fileId: string; code: string }> = [];
  const timers: Array<{ fn: () => void; ms: number }> = []; // retry timers: a test fires them by hand
  const replies = createChannelReplies({
    channels, host, now: () => clock.now, redact: (t) => t, files: filesOut,
    audit: { record: (e: unknown) => { audit.push(e as { kind: string; detail?: string }); }, recent: () => [] } as never,
    mark: () => undefined,
    markFile: (_c, seq, fileId, m) => fileMarks.push({ seq, fileId, code: m.code }),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return { cancel: () => undefined }; },
  });
  add("b1");
  routes.set("b1/10", { group: "G", lastMessage: "m9" });
  const post = (x: { seq?: number; threadSeq?: number; agentId?: string; files: string[]; tainted?: boolean; conversationId?: string }) =>
    replies.agentPosted({ conversationId: x.conversationId ?? "c1", seq: x.seq ?? 12, threadSeq: x.threadSeq ?? 10, agentId: x.agentId ?? "a1", text: "here", files: x.files, tainted: x.tainted });
  const fileOut = () => audit.filter((a) => a.kind === "channel.file_out").map((a) => a.detail);
  return { rows, routes, add, put, files, quarantine, filesOut, replies, calls, audit, fileMarks, post, fileOut, clock, reads, timers };
}

describe("#1794 §6.1 what may leave Orcie", () => {
  it("sends the bound agent's ready file with the text, with a ref for this reply, and audits it ok", async () => {
    const s = setup();
    s.put("f1");
    s.post({ files: ["f1"] });
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.req.text).toBe("here");
    expect(s.calls[0]!.req.files).toEqual([{ fileRef: "ref1", name: "f1.png", size: 9, contentType: "image/png" }]);
    expect(s.fileOut()).toEqual(["p1 b1 c1 12 f1 9 ok"]);
    expect(s.fileMarks).toEqual([]);
  });

  it("not_bound_room: a file from another room, or another post, does not go", async () => {
    const s = setup();
    s.put("f1", { conversationId: "c2" });
    s.put("f2", { messageSeq: 11 });
    s.put("f3");
    s.post({ files: ["f1", "f2", "f3", "nope"] });
    await flush();
    expect(s.calls[0]!.req.files?.map((f) => f.name)).toEqual(["f3.png"]);
    expect(s.fileOut()).toEqual(expect.arrayContaining(["p1 b1 c1 12 f1 9 refused not_bound_room", "p1 b1 c1 12 f2 9 refused not_bound_room", "p1 b1 c1 12 nope 0 refused not_bound_room"]));
    expect(s.fileMarks.map((m) => `${m.fileId} ${m.code}`).sort()).toEqual(["f1 not_bound_room", "f2 not_bound_room", "nope not_bound_room"]);
  });

  it("not_bound_room at the check: a post that isn't the bound agent's in the bound room carries nothing", () => {
    const s = setup();
    s.put("f1");
    const b = s.rows.get("b1")!;
    for (const p of [{ agentId: "a2", conversationId: "c1" }, { agentId: "a1", conversationId: "c2" }]) {
      const r = s.filesOut.check(b, { ...p, seq: 12, tainted: false, fileIds: ["f1"] });
      expect(r.send).toEqual([]);
      expect(r.refused).toEqual([{ fileId: "f1", bytes: 9, code: "not_bound_room" }]);
    }
  });

  it("a member's post sends nothing at all, files included", async () => {
    const s = setup();
    s.put("f1");
    s.post({ agentId: "member-1", files: ["f1"] });
    await flush();
    expect(s.calls).toEqual([]);
    expect(s.fileOut()).toEqual([]);
  });

  it("Files to the group off sends the text only, and the file is marked not sent", async () => {
    for (const o of [{ view: { out: false } }, { view: null }, { manifestOut: false }]) {
      const s = setup(o);
      s.put("f1");
      s.post({ files: ["f1"] });
      await flush();
      expect(s.calls).toHaveLength(1);
      expect(s.calls[0]!.req.text).toBe("here");
      expect(s.calls[0]!.req.files).toBeUndefined();
      expect(s.fileOut()).toEqual(["p1 b1 c1 12 f1 9 refused files_off"]);
      expect(s.fileMarks).toEqual([{ seq: 12, fileId: "f1", code: "files_off" }]);
    }
  });

  it("holds_secret: a text file with a live secret stays, checked as utf8 and latin1", async () => {
    const s = setup({ secret: /sk-live-abc|cafÃ©/ });
    s.put("t1", { contentType: "text/plain; charset=utf-8", name: "notes.txt", body: "key sk-live-abc" });
    s.put("t2", { contentType: "text/plain", name: "latin.txt", body: "café" }); // only the latin1 read shows the two bytes of é
    s.put("t3", { contentType: "text/plain", name: "ok.txt", body: "hello" });
    s.post({ files: ["t1", "t2", "t3"] });
    await flush();
    expect(s.calls[0]!.req.files?.map((f) => f.name)).toEqual(["ok.txt"]);
    expect(s.fileOut()).toEqual(expect.arrayContaining(["p1 b1 c1 12 t1 15 refused holds_secret", "p1 b1 c1 12 t2 5 refused holds_secret", "p1 b1 c1 12 t3 5 ok"]));
    expect(JSON.stringify(s.audit)).not.toContain("sk-live");
  });

  it("no file on a guest (tainted) turn's answer; the text still goes", async () => {
    const s = setup();
    s.put("f1");
    s.post({ files: ["f1"], tainted: true });
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.req.files).toBeUndefined();
    expect(s.fileOut()).toEqual(["p1 b1 c1 12 f1 9 refused tainted"]);
  });

  it("refuses not_ready, too_large, bad_type, and marks a file the plugin answered with an error", async () => {
    const s = setup({ view: { maxBytes: 4 * 1024 }, answer: (req) => ({ ok: true, files: (req.files ?? []).map(() => ({ error: "vendor_said_no" })) }) });
    s.put("r1", { state: "fetching" });
    s.put("big", { size: 5 * 1024 });
    s.put("zip", { contentType: "application/zip" });
    s.put("ok");
    s.post({ files: ["r1", "big", "zip", "ok"] });
    await flush();
    expect(s.fileOut()).toEqual(expect.arrayContaining(["p1 b1 c1 12 r1 9 refused not_ready", "p1 b1 c1 12 big 5120 refused too_large", "p1 b1 c1 12 zip 9 refused bad_type", "p1 b1 c1 12 ok 9 error vendor_said_no"]));
    expect(s.fileMarks.find((m) => m.fileId === "ok")?.code).toBe("error");
  });

  // §6.1 step 6: per binding, FL.outFilesPerHour files an hour and FL.outBytesPerDay bytes a day. Each post is its own reply in
  // its own thread, so the replies' per-thread limit never is what stops it.
  const sendOne = async (s: ReturnType<typeof setup>, seq: number, size?: number) => {
    const id = `s${seq}`;
    s.put(id, { messageSeq: seq, ...(size === undefined ? {} : { size }) });
    const before = s.calls.length;
    s.routes.set(`b1/${seq}`, { group: "G", lastMessage: "m" });
    s.post({ seq, threadSeq: seq, files: [id] });
    await flush();
    return { id, sent: (s.calls[before]?.req.files ?? []).map((f) => f.name) };
  };

  it("limited: the file over the hour's count stays, the text still goes, and an hour later files go again", async () => {
    const s = setup();
    for (let i = 1; i < FL.outFilesPerHour; i++) expect((await sendOne(s, 100 + i)).sent).toEqual([`s${100 + i}.png`]);
    // One post with two files at the last free slot: the first takes it, the second is over.
    s.put("x1", { messageSeq: 200 });
    s.put("x2", { messageSeq: 200 });
    s.routes.set("b1/200", { group: "G", lastMessage: "m" });
    s.post({ seq: 200, threadSeq: 200, files: ["x1", "x2"] });
    await flush();
    expect(s.calls.at(-1)!.req.files?.map((f) => f.name)).toEqual(["x1.png"]);
    expect(s.fileOut()).toContain("p1 b1 c1 200 x2 9 limited");
    const over = await sendOne(s, 201);
    expect(over.sent).toEqual([]);
    expect(s.calls.at(-1)!.req.text).toBe("here");
    expect(s.fileMarks.filter((m) => m.code === "limited").map((m) => m.fileId)).toEqual(["x2", "s201"]);
    s.clock.now += 60 * 60 * 1000 + 1;
    expect((await sendOne(s, 202)).sent).toEqual(["s202.png"]);
  });

  it("limited: the file that would pass the day's bytes stays, still an hour later, and goes the next day", async () => {
    const s = setup({ view: { maxBytes: FL.maxBytes } });
    const n = Math.floor(FL.outBytesPerDay / FL.maxBytes);
    expect(n).toBeLessThan(FL.outFilesPerHour); // so the bytes, not the count, are what refuses
    for (let i = 1; i <= n; i++) expect((await sendOne(s, 300 + i, FL.maxBytes)).sent).toEqual([`s${300 + i}.png`]);
    const over = await sendOne(s, 400, FL.outBytesPerDay - n * FL.maxBytes + 1);
    expect(over.sent).toEqual([]);
    expect(s.fileOut().at(-1)).toMatch(/ s400 1 limited$/);
    s.clock.now += 60 * 60 * 1000 + 1;
    expect((await sendOne(s, 401, FL.maxBytes)).sent).toEqual([]);
    s.clock.now += 24 * 60 * 60 * 1000;
    expect((await sendOne(s, 402, FL.maxBytes)).sent).toEqual(["s402.png"]);
  });
});

describe("#1794 §7 revoke cuts the binding's transfers", () => {
  it("revoke during a download and an upload aborts both within 5 s, empties quarantine and makes the refs invalid", async () => {
    const s = setup({ hold: true });
    s.put("f1");
    const qdir = join(s.quarantine, "b1");
    mkdirSync(qdir, { recursive: true });
    writeFileSync(join(qdir, "part-1"), "half a download");
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    const down = s.filesOut.track("p1", "b1", "download");
    if ("error" in down) throw new Error("download refused");
    const up = s.filesOut.open("p1", { bindingId: "b1" }, ref);
    if ("error" in up) throw new Error(`upload refused ${up.error}`);
    expect(s.filesOut.running("b1")).toBe(2);
    const t0 = Date.now();
    const both = Promise.all([down.signal, up.signal].map((sig) => new Promise<number>((r) => sig.addEventListener("abort", () => r(Date.now() - t0), { once: true }))));
    expect(s.replies.revoke("p1", "b1", "owner")).toBe(true);
    const took = await both;
    for (const ms of took) expect(ms).toBeLessThan(5_000);
    expect(s.filesOut.running("b1")).toBe(0);
    expect(existsSync(qdir)).toBe(false);
    expect(readdirSync(s.quarantine)).toEqual([]);
    expect(s.filesOut.open("p1", { bindingId: "b1" }, ref)).toEqual({ error: "file_scope" });
    expect(s.filesOut.track("p1", "b1", "download")).toEqual({ error: "revoked" });
    expect(s.fileOut()).toEqual(["p1 b1 c1 12 f1 9 dropped revoked"]);
  });

  it("a binding that goes off after the ref was given out, before cut has run, opens nothing: no bytes read, no upload", async () => {
    const s = setup({ hold: true });
    s.put("f1");
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    // The row is revoked (e.g. by another path) and the refs are still there: `open` reads `on` again instead of trusting them.
    s.rows.set("b1", { ...s.rows.get("b1")!, state: "revoked" });
    expect(s.filesOut.open("p1", { bindingId: "b1" }, ref)).toEqual({ error: "revoked" });
    expect(s.reads).toEqual([]);
    expect(s.filesOut.running("b1")).toBe(0);
  });

  it("a ref opens only for its own binding and plugin", async () => {
    const s = setup({ hold: true });
    s.put("f1");
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    expect(s.filesOut.open("p1", { bindingId: "b2" }, ref)).toEqual({ error: "file_scope" });
    expect(s.filesOut.open("p2", { bindingId: "b1" }, ref)).toEqual({ error: "file_scope" });
    expect(s.filesOut.open("p1", undefined, ref)).toEqual({ error: "file_scope" });
    s.calls[0]!.done({ ok: true, files: [{ ok: true }] });
    await flush();
    expect(s.filesOut.open("p1", { bindingId: "b1" }, ref)).toEqual({ error: "file_scope" }); // released when the reply ended
  });
});

// §10.3 acceptance: two made-up plugins send the same file two ways. These names live in tests only; core never names them.
describe("#1794 §10.3 acceptance: bodyFile PUT and multipart", () => {
  function fetcher(pluginId: string, host: string, open: NonNullable<PluginFetchOptions["files"]>["open"], statuses: number[] = []) {
    const sent: Array<{ url: string; method?: string; headers: Record<string, string>; body: Buffer }> = [];
    const audit: AuditEvent[] = [];
    const request: NonNullable<PluginFetchOptions["request"]> = async (_a, u, init) => {
      const b = init.body;
      sent.push({ url: u.href, method: init.method, headers: { ...(init.headers as Record<string, string>) }, body: b === undefined ? Buffer.alloc(0) : Buffer.from(b as Uint8Array) });
      return new Response("{\"ok\":true}", { status: statuses.shift() ?? 200 });
    };
    const f = createPluginFetch({
      pluginId, grants: { net: [host], secrets: [] }, secretValue: () => undefined, resolve: async () => ["93.184.216.34"],
      audit: { record: (e: AuditEvent) => { audit.push(e); }, recent: () => [], page: () => [] },
      own: new Set<string>(), request, files: { open }, bindingScope: () => ({ bindingId: "b1", channelId: "chat" }),
    });
    return { f, sent, audit };
  }
  const opener = (s: ReturnType<typeof setup>, pluginId: string) => (scope: { bindingId: string } | undefined, ref: string) => s.filesOut.open(pluginId, scope, ref);

  it("chat-relay-two PUTs the file as the whole body, as its stored type", async () => {
    const s = setup({ hold: true });
    s.put("f1", { body: "\u0089PNG-image" });
    s.rows.set("b1", { ...s.rows.get("b1")!, pluginId: "chat-relay-two" });
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    const x = fetcher("chat-relay-two", "files.relay.example", opener(s, "chat-relay-two"));
    const r = await x.f({ url: "https://files.relay.example/upload/1", method: "PUT", bodyFile: ref } as never);
    expect(r.status).toBe(200);
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]!.method).toBe("PUT");
    expect(x.sent[0]!.headers["content-type"]).toBe("image/png");
    expect(x.sent[0]!.body.equals(Buffer.from("\u0089PNG-image"))).toBe(true);
    expect(x.audit.map((e) => e.detail)[0]).toMatch(/^chat-relay-two PUT files\.relay\.example 200 \d+ file 11$/);
    expect(s.filesOut.running("b1")).toBe(0); // the upload ended
  });

  it("chat-bridge sends it in a multipart body core builds", async () => {
    const s = setup({ hold: true });
    s.put("f1", { body: "image-bytes" });
    s.rows.set("b1", { ...s.rows.get("b1")!, pluginId: "chat-bridge" });
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    const x = fetcher("chat-bridge", "api.chat.example", opener(s, "chat-bridge"));
    await x.f({ url: "https://api.chat.example/v1/files", method: "POST", multipart: [{ name: "note", value: "hi" }, { name: "file", fileRef: ref, filename: "a.png" }] } as never);
    const ct = x.sent[0]!.headers["content-type"]!;
    expect(ct).toMatch(/^multipart\/form-data; boundary=/);
    const body = x.sent[0]!.body.toString("latin1");
    expect(body).toContain("name=\"note\"");
    expect(body).toContain("filename=\"a.png\"");
    expect(body).toContain("image-bytes");
    expect(x.audit.map((e) => e.detail)[0]).toMatch(/^chat-bridge POST api\.chat\.example 200 \d+ file 11$/);
  });

  it("a revoke while the upload hangs at the vendor ends the fetch as revoked within 5 s", async () => {
    const s = setup({ hold: true });
    s.put("f1");
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    const f = createPluginFetch({
      pluginId: "p1", grants: { net: ["files.relay.example"], secrets: [] }, secretValue: () => undefined, resolve: async () => ["93.184.216.34"],
      audit: { record: () => undefined, recent: () => [], page: () => [] }, own: new Set<string>(),
      request: (_a, _u, init) => new Promise<Response>((_r, no) => init.signal?.addEventListener("abort", () => no(new Error("aborted")), { once: true })),
      files: { open: (scope, r) => s.filesOut.open("p1", scope, r) }, bindingScope: () => ({ bindingId: "b1", channelId: "chat" }),
    });
    const t0 = Date.now();
    const out = f({ url: "https://files.relay.example/u", method: "PUT", bodyFile: ref } as never).then(() => "ok", (e) => e instanceof PluginFetchError ? e.code : String(e));
    await flush();
    expect(s.filesOut.running("b1")).toBe(1);
    s.replies.revoke("p1", "b1", "owner");
    expect(await out).toBe("revoked");
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(s.filesOut.running("b1")).toBe(0);
  });

  it("another plugin's ref, or none from this reply, is file_scope and nothing is sent", async () => {
    const s = setup({ hold: true });
    s.put("f1");
    s.post({ files: ["f1"] });
    await flush();
    const ref = s.calls[0]!.req.files![0]!.fileRef;
    const x = fetcher("chat-bridge", "api.chat.example", opener(s, "chat-bridge"));
    for (const r of [ref, "made-up"]) {
      const e = await x.f({ url: "https://api.chat.example/v1/files", method: "PUT", bodyFile: r } as never).then(() => "ok", (err) => err instanceof PluginFetchError ? err.code : String(err));
      expect(e).toBe("file_scope");
    }
    expect(x.sent).toEqual([]);
  });

  // The §6.1 cases above, run for both made-up plugins through the same code path, each with its own upload shape. A refused
  // file gets no fileRef, so the plugin has nothing to send: if a check is dropped, the file gets a ref and reaches the vendor.
  const PLUGINS = [
    { id: "chat-bridge", host: "api.chat.example", call: (ref: string) => ({ url: "https://api.chat.example/v1/files", method: "POST", multipart: [{ name: "file", fileRef: ref, filename: "a.png" }] }) },
    { id: "chat-relay-two", host: "files.relay.example", call: (ref: string) => ({ url: "https://files.relay.example/upload/1", method: "PUT", bodyFile: ref }) },
  ];
  type Case = { code: string; o?: Parameters<typeof setup>[0]; put?: Partial<StoredFile> & { body?: string }; tainted?: boolean; before?: (s: ReturnType<typeof setup>) => Promise<void> };
  const CASES: Case[] = [
    { code: "not_bound_room", put: { conversationId: "c2" } },
    { code: "files_off", o: { view: { out: false } } },
    { code: "holds_secret", put: { contentType: "text/plain", name: "n.txt", body: "key sk-live-abc1" } },
    { code: "tainted", tainted: true },
    { code: "not_ready", put: { state: "fetching" } as Partial<StoredFile> },
    { code: "too_large", o: { view: { maxBytes: 1024 } }, put: { size: 2048 } },
    { code: "bad_type", put: { contentType: "application/zip" } },
    { code: "limited", before: async (s) => {
      for (let i = 1; i <= FL.outFilesPerHour; i++) {
        s.put(`h${i}`, { messageSeq: 100 + i });
        s.routes.set(`b1/${100 + i}`, { group: "G", lastMessage: "m" });
        s.post({ seq: 100 + i, threadSeq: 100 + i, files: [`h${i}`] });
        await flush();
        end(s, s.calls.length - 1);
        await flush();
      }
    } },
  ];
  const bind = (s: ReturnType<typeof setup>, pid: string) => s.rows.set("b1", { ...s.rows.get("b1")!, pluginId: pid });
  const end = (s: ReturnType<typeof setup>, i: number) => s.calls[i]!.done({ ok: true, files: (s.calls[i]!.req.files ?? []).map(() => ({ ok: true as const })) });

  for (const p of PLUGINS) {
    it(`${p.id}: the bound agent's file reaches the vendor through its own upload shape`, async () => {
      const s = setup({ hold: true });
      bind(s, p.id);
      s.put("f1", { body: "image-bytes" });
      s.post({ files: ["f1"] });
      await flush();
      const ref = s.calls[0]!.req.files![0]!.fileRef;
      const x = fetcher(p.id, p.host, opener(s, p.id));
      await x.f(p.call(ref) as never);
      expect(x.sent).toHaveLength(1);
      expect(x.sent[0]!.body.toString("latin1")).toContain("image-bytes");
      end(s, 0);
      await flush();
      expect(s.fileOut()).toEqual([`${p.id} b1 c1 12 f1 11 ok`]);
    });

    for (const c of CASES) {
      it(`${p.id}: ${c.code} gives the plugin no ref, so nothing reaches the vendor; the text still goes`, async () => {
        const s = setup({ hold: true, ...c.o });
        bind(s, p.id);
        await c.before?.(s);
        const before = s.calls.length;
        s.put("f1", c.put);
        s.post({ files: ["f1"], tainted: c.tainted });
        await flush();
        expect(s.calls).toHaveLength(before + 1);
        expect(s.calls[before]!.req.text).toBe("here");
        expect(s.calls[before]!.req.files ?? []).toEqual([]);
        // While the reply is open, the ref the file would have had opens nothing.
        const x = fetcher(p.id, p.host, opener(s, p.id));
        const e = await x.f(p.call(`ref${before + 1}`) as never).then(() => "ok", (err) => err instanceof PluginFetchError ? err.code : String(err));
        expect(e).toBe("file_scope");
        expect(x.sent).toEqual([]);
        end(s, before);
        await flush();
        expect(s.fileOut().at(-1)).toMatch(new RegExp(`^${p.id} b1 c1 12 f1 \\d+ ${c.code === "limited" ? "limited" : `refused ${c.code}`}$`));
      });
    }

    // Upload retry: the plugin answers "stopped", core tries again on its timer. The retry gets a new ref, the old ref opens
    // nothing, and the file counts against the rate once: 19 files already went this hour, so a second count would refuse it.
    it(`${p.id}: upload retry gets a new ref, the old ref is dead, and the file is counted once`, async () => {
      const s = setup({ hold: true });
      bind(s, p.id);
      for (let i = 1; i < FL.outFilesPerHour; i++) {
        s.put(`h${i}`, { messageSeq: 100 + i });
        s.routes.set(`b1/${100 + i}`, { group: "G", lastMessage: "m" });
        s.post({ seq: 100 + i, threadSeq: 100 + i, files: [`h${i}`] });
        await flush();
        end(s, s.calls.length - 1);
        await flush();
      }
      const before = s.calls.length;
      expect(before).toBe(FL.outFilesPerHour - 1);
      s.put("f1", { body: "image-bytes" });
      s.post({ files: ["f1"] });
      await flush();
      const old = s.calls[before]!.req.files![0]!.fileRef;
      s.calls[before]!.done({ ok: false, code: "stopped" } as never);
      await flush();
      expect(s.timers).toHaveLength(1);
      s.timers[0]!.fn();
      await flush();
      expect(s.calls).toHaveLength(before + 2);
      expect(s.calls[before + 1]!.req.key).toBe(s.calls[before]!.req.key);
      const ref = s.calls[before + 1]!.req.files![0]!.fileRef;
      expect(ref).toBeTruthy();
      expect(ref).not.toBe(old);
      const x = fetcher(p.id, p.host, opener(s, p.id));
      const e = await x.f(p.call(old) as never).then(() => "ok", (err) => err instanceof PluginFetchError ? err.code : String(err));
      expect(e).toBe("file_scope");
      expect(x.sent).toEqual([]);
      await x.f(p.call(ref) as never);
      expect(x.sent).toHaveLength(1);
      expect(x.sent[0]!.body.toString("latin1")).toContain("image-bytes");
      end(s, before + 1);
      await flush();
      expect(s.fileOut().filter((l) => / f1 /.test(l!))).toEqual([`${p.id} b1 c1 12 f1 11 ok`]);
    });

    // Upload retry at the vendor: the first upload gets a 503, the plugin sends the same ref again inside the same reply,
    // the vendor gets the bytes once more, and the reply ends with a single ok.
    it(`${p.id}: upload retry after a vendor 503 reuses the same ref and fileOut ends ok`, async () => {
      const s = setup({ hold: true });
      bind(s, p.id);
      s.put("f1", { body: "image-bytes" });
      s.post({ files: ["f1"] });
      await flush();
      const ref = s.calls[0]!.req.files![0]!.fileRef;
      const x = fetcher(p.id, p.host, opener(s, p.id), [503]);
      expect((await x.f(p.call(ref) as never)).status).toBe(503);
      expect(s.filesOut.running("b1")).toBe(0);
      expect((await x.f(p.call(ref) as never)).status).toBe(200);
      expect(x.sent).toHaveLength(2);
      for (const r of x.sent) expect(r.body.toString("latin1")).toContain("image-bytes");
      expect(x.audit.map((e) => / (\d{3}) /.exec(e.detail ?? "")?.[1])).toEqual(["503", "200"]);
      end(s, 0);
      await flush();
      expect(s.calls).toHaveLength(1);
      expect(s.fileOut()).toEqual([`${p.id} b1 c1 12 f1 11 ok`]);
    });

    it(`${p.id}: a member's post sends nothing at all`, async () => {
      const s = setup();
      bind(s, p.id);
      s.put("f1");
      s.post({ agentId: "member-1", files: ["f1"] });
      await flush();
      expect(s.calls).toEqual([]);
      expect(s.fileOut()).toEqual([]);
    });

    it(`${p.id}: revoke during a download and an upload at the vendor cuts both within 5 s and empties quarantine`, async () => {
      const s = setup({ hold: true });
      bind(s, p.id);
      s.put("f1");
      s.post({ files: ["f1"] });
      await flush();
      const ref = s.calls[0]!.req.files![0]!.fileRef;
      mkdirSync(join(s.quarantine, "b1"), { recursive: true });
      writeFileSync(join(s.quarantine, "b1", "part"), "x");
      const down = s.filesOut.track(p.id, "b1", "download");
      if ("error" in down) throw new Error(down.error);
      const f = createPluginFetch({
        pluginId: p.id, grants: { net: [p.host], secrets: [] }, secretValue: () => undefined, resolve: async () => ["93.184.216.34"],
        audit: { record: () => undefined, recent: () => [], page: () => [] }, own: new Set<string>(),
        request: (_a, _u, init) => new Promise<Response>((_r, no) => init.signal?.addEventListener("abort", () => no(new Error("aborted")), { once: true })),
        files: { open: opener(s, p.id) }, bindingScope: () => ({ bindingId: "b1", channelId: "chat" }),
      });
      const t0 = Date.now();
      const up = f(p.call(ref) as never).then(() => "ok", (e) => e instanceof PluginFetchError ? e.code : String(e));
      await flush();
      expect(s.filesOut.running("b1")).toBe(2);
      expect(s.replies.revoke(p.id, "b1", "owner")).toBe(true);
      expect(await up).toBe("revoked");
      expect(down.signal.aborted).toBe(true);
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(s.filesOut.running("b1")).toBe(0);
      expect(existsSync(join(s.quarantine, "b1"))).toBe(false);
    });
  }
});

describe("#1794 §10.3 core names no plugin or vendor", () => {
  // Vendor names match as prefixes, so googleapis.com or slack_api is caught too.
  const banned = /chat-relay-two|chat-bridge|relay\.example|chat\.example|\b(slack|discord|telegram|whatsapp|mattermost|msteams|microsoft ?teams|google|gchat|wechat|wecom|feishu|lark|dingtalk)/i;
  // The channel file code both ways: every server source on the channel, fetch (saveTo in, bodyFile and multipart out) or plugin
  // host path, so slice 2's inbound files join the scan by name, plus the contract and SDK types that carry files in and out.
  const repo = join(__dirname, "../../..");
  const scanned = () => [
    ...(readdirSync(join(repo, "server/src"), { recursive: true }) as string[])
      .filter((f) => /\.ts$/.test(f) && /(channel|plugin-fetch|plugin-host|quarantine)/.test(f)).map((f) => join("server/src", f)),
    "contract/src/plugins.ts", "plugin-sdk/src/manifest.ts", "plugin-sdk/src/runtime.ts",
  ];

  it("the channel file sources, in and out, hold no plugin id or vendor name", () => {
    const files = scanned();
    for (const f of ["server/src/domain/channel-files-in.ts", "server/src/domain/channel-files-out.ts", "server/src/domain/channel-replies.ts", "server/src/domain/plugin-channel.ts",
      "server/src/domain/plugin-chat-channels.ts", "server/src/adapters/sqlite-channels.ts", "server/src/adapters/plugin-fetch.ts", "server/src/domain/plugin-host.ts"]) {
      expect(files).toContain(f);
    }
    for (const f of files) {
      const hit = readFileSync(join(repo, f), "utf8").split("\n").find((l) => banned.test(l));
      expect(hit, f).toBeUndefined();
    }
  });

  it("the check bites: each banned name, as it would appear in code, is caught", () => {
    for (const l of ["const host = \"www.googleapis.com\";", "// Google Chat sends", "slack_api", "api.telegram.org", "if (pluginId === \"chat-bridge\")",
      "files.relay.example", "discordapp", "Microsoft Teams", "open.feishu.cn"]) expect(banned.test(l), l).toBe(true);
    for (const l of ["const fileRef = random();", "channel.reply", "groupLabel"]) expect(banned.test(l), l).toBe(false);
  });
});
