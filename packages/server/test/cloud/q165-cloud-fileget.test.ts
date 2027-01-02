// Q165 [automapal-orcie-be-3] (#2038, d1794 §3.2): a file from a shared-mode space. channel-files-in sends `channel.file_get` with
// `mode: "cloud"` for a shared-mode binding, and the plugin's `cloud.call` with `saveTo` (a media GET) writes into that saveRef's
// slot. Real channel-files-in and cloud-call, a fake plugin and cloud.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_CHANNEL_FILE_LIMITS as FL, PLUGIN_CLOUD_CALL_LIMITS as L } from "@orcie/contract";
import { createChannelFilesIn, type ChannelFilesIn } from "../../src/domain/channel-files-in.js";
import { createCloudCall, type CloudCallSend, type SharedBinding } from "../../src/domain/cloud-call.js";
import type { PluginFetchSaveSlot } from "../../src/adapters/plugin-fetch.js";
import type { ChannelBindingRow } from "../../src/ports.js";

const PID = "chat";
const SHARED: SharedBinding = { provider: "chat-test", space: "spaces/AAA", bindingRef: "bref_1" };
const PDF = Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj\n", "latin1");
const MEDIA = { method: "GET", path: "media/ATT1", media: true } as const;
const binding = (bindingId: string): ChannelBindingRow => ({
  bindingId, pluginId: PID, channelId: "chat", groupLabel: "#g", conversationId: `c-${bindingId}`, agentId: "ag-1",
  grant: "discuss", senders: "all", state: "on", createdBy: "owner",
} as ChannelBindingRow);

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type FileGet = { bindingRef: string; key: string; saveRef: string; mode?: "cloud" };
function world(o: { shared?: Set<string>; answer?: CloudCallSend; serve?: (p: FileGet) => Promise<unknown>; maxBytes?: number } = {}) {
  const shared = o.shared ?? new Set(["b-S"]);
  const q = mkdtempSync(join(tmpdir(), "orcie-q165-")); dirs.push(q);
  const gets: FileGet[] = [];
  const serving: Promise<unknown>[] = [];
  const sent: unknown[] = [];
  const audits: string[] = [];
  const stored: Buffer[] = [];
  let n = 0;
  const cc = createCloudCall({
    sharedBinding: (pid, s) => (pid === PID && shared.has(s.bindingId) ? SHARED : undefined),
    send: async (_b, req) => { sent.push(req); return o.answer ?? { kind: "ok", status: 200, headers: { "content-type": "application/pdf" }, body: PDF.toString("base64url") }; },
    nowMs: () => 1_800_000_000_000,
    audit: (_k, d) => { audits.push(d); },
    saveSlot: (pid, ref) => fi.saveSlot(pid, ref),
  });
  // The plugin, as google-chat does it: a cloud-mode file_get fetches through cloud.call with saveTo.
  const serve = o.serve ?? (async (p: FileGet) => (p.mode === "cloud" ? cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined) : {}));
  const fi: ChannelFilesIn = createChannelFilesIn({
    settings: () => ({ in: true, maxBytes: o.maxBytes ?? FL.bindingBytesDefault, letIn: [] }),
    manifestIn: () => true,
    bindingRef: (b) => `ref-${b.bindingId}`,
    fileGet: (_pid, p) => { gets.push(p); const c = serve(p); serving.push(c); return c; },
    shared: (pid, b) => cc.isShared(pid, { bindingId: b.bindingId, channelId: b.channelId }),
    store: (f) => { stored.push(f.bytes); return `file-${stored.length}`; },
    on: () => true,
    audit: () => {},
    now: () => 1_800_000_000_000,
    quarantineDir: join(q, "quarantine"),
    random: () => `r${++n}`,
  });
    // The slot settles the row before the plugin's cloud.call answer is back: wait for both.
  const run = async (b: ChannelBindingRow, name = "a.pdf") => {
    const [row] = fi.accept(b, "m1", [{ key: "k1", name }], { seq: 1 });
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(serving);
    return fi.rows(b.bindingId).find((r) => r.id === row!.id)!;
  };
  return { fi, cc, gets, sent, audits, stored, run };
}

describe("Q165 channel.file_get mode", () => {
  it("says mode: cloud for a shared-mode binding, and nothing for an own-mode one", async () => {
    const w = world({ serve: async () => ({}) });
    w.fi.accept(binding("b-S"), "m1", [{ key: "k1", name: "a.pdf" }], { seq: 1 });
    w.fi.accept(binding("b-O"), "m2", [{ key: "k2", name: "b.pdf" }], { seq: 2 });
    await new Promise((r) => setTimeout(r, 10));
    expect(w.gets.find((g) => g.key === "k1")).toMatchObject({ mode: "cloud" });
    expect(w.gets.find((g) => g.key === "k2")).not.toHaveProperty("mode");
  });
});

describe("Q165 cloud.call saveTo", () => {
  it("a shared-mode file comes through cloud.call into the slot: stored, the answer has size and no body, the cloud never sees saveTo", async () => {
    const w = world();
    const done = await w.run(binding("b-S"));
    expect(done).toMatchObject({ state: "ready", size: PDF.length });
    expect(Buffer.concat(w.stored)).toEqual(PDF);
    expect(w.sent).toEqual([MEDIA]);
    expect(w.audits).toEqual([`GET media/{} save 200 ${PDF.length}`]);
  });

  it("answers {status, headers, size} with no body", async () => {
    let answer: unknown;
    const w = world({ serve: async (p) => { answer = await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined); return {}; } });
    await w.run(binding("b-S"));
    expect(answer).toEqual({ status: 200, headers: { "content-type": "application/pdf" }, size: PDF.length });
  });

  it("the scope is the slot's binding: an own-mode binding's saveRef is not_shared and saves nothing", async () => {
    let answer: unknown;
    const w = world({ serve: async (p) => { answer = await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, { bindingId: "b-S", channelId: "chat" }); return {}; } });
    await w.run(binding("b-O"));
    expect(answer).toEqual({ error: { code: "not_shared" } });
    expect(w.sent).toEqual([]);
    expect(w.stored).toEqual([]);
  });

  it("a saveRef is good once: the second call is save_used, as is an unknown ref", async () => {
    const answers: unknown[] = [];
    const w = world({ serve: async (p) => {
      answers.push(await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined));
      answers.push(await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined));
      return {};
    } });
    await w.run(binding("b-S"));
    expect(answers[1]).toEqual({ error: { code: "save_used" } });
    expect(await w.cc.call(PID, { ...MEDIA, saveTo: "nope" }, undefined)).toEqual({ error: { code: "save_used" } });
    expect(w.sent).toHaveLength(1);
  });

  it("bad_params without taking the slot: saveTo needs GET, media: true, no body and a plain ref", async () => {
    const answers: unknown[] = [];
    const w = world({ serve: async (p) => {
      for (const bad of [{ ...MEDIA, method: "POST" }, { ...MEDIA, media: false }, { method: "GET", path: "media/ATT1" }, { ...MEDIA, body: "{}" }, { ...MEDIA, saveTo: 7 }, { ...MEDIA, saveTo: "a/b" }, { ...MEDIA, saveTo: undefined }]) {
        answers.push(await w.cc.call(PID, { ...bad, ...("saveTo" in bad ? {} : { saveTo: p.saveRef }) }, undefined));
      }
      answers.push(await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined)); // the slot is still there
      return {};
    } });
    const done = await w.run(binding("b-S"));
    expect(answers.slice(0, 7)).toEqual(Array(7).fill({ error: { code: "bad_params" } }));
    expect(answers[7]).toMatchObject({ status: 200, size: PDF.length });
    expect(done).toMatchObject({ state: "ready" });
  });

  it("over the binding's cap: too_large, the row is blocked and nothing is stored", async () => {
    const big = Buffer.alloc(FL.maxBytesMin + 1, 7);
    let answer: unknown;
    const w = world({ maxBytes: FL.maxBytesMin, answer: { kind: "ok", status: 200, headers: {}, body: big.toString("base64url") },
      serve: async (p) => { answer = await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined); return {}; } });
    const done = await w.run(binding("b-S"), "big.bin");
    expect(answer).toEqual({ error: { code: "too_large" } });
    expect(done).toMatchObject({ state: "blocked", code: "too_large" });
    expect(w.stored).toEqual([]);
  });

  it("a non-2xx keeps nothing and answers size 0; a cloud error is passed on and fails the slot", async () => {
    for (const [answer, want] of [
      [{ kind: "ok", status: 404, headers: {}, body: Buffer.from("nope").toString("base64url") }, { status: 404, headers: {}, size: 0 }],
      [{ kind: "error", code: "path_not_allowed" }, { error: { code: "path_not_allowed" } }],
    ] as const) {
      let got: unknown;
      const w = world({ answer: answer as CloudCallSend, serve: async (p) => { got = await w.cc.call(PID, { ...MEDIA, saveTo: p.saveRef }, undefined); return {}; } });
      const done = await w.run(binding("b-S"));
      expect(got).toEqual(want);
      expect(done.state).toBe("scanning"); // the first attempt failed: retried later, nothing kept
      expect(w.stored).toEqual([]);
    }
  });
});

describe("Q165 cloud.call saveTo, unit", () => {
  const slot = (o: { aborted?: boolean; maxBytes?: number } = {}) => {
    const s = { wrote: [] as Uint8Array[], done: [] as number[], failed: [] as string[] };
    const ac = new AbortController();
    if (o.aborted) ac.abort();
    const v: PluginFetchSaveSlot = { bindingId: "b-S", channelId: "chat", maxBytes: o.maxBytes ?? 1 << 20, signal: ac.signal,
      write: (c) => { s.wrote.push(c); }, done: (n) => { s.done.push(n); }, fail: (c) => { s.failed.push(c); } };
    return { s, v };
  };
  const cc = (o: { slot?: ReturnType<typeof slot>["v"] | "save_used" | "revoked"; noSlot?: boolean; shared?: boolean; answer?: () => CloudCallSend; now?: () => number } = {}) => {
    const sent: unknown[] = [];
    const c = createCloudCall({
      sharedBinding: () => (o.shared === false ? undefined : SHARED),
      send: async (_b, req) => { sent.push(req); return o.answer?.() ?? { kind: "ok", status: 200, headers: {}, body: Buffer.from("hello").toString("base64") }; },
      nowMs: o.now ?? (() => 1_800_000_000_000),
      audit: () => {},
      ...(o.noSlot ? {} : { saveSlot: () => o.slot ?? "save_used" }),
    });
    return { c, sent };
  };
  const SAVE = { ...MEDIA, saveTo: "ref1" };

  it("writes the decoded bytes (standard base64 or base64url) and calls done with their size", async () => {
    const a = slot();
    expect(await cc({ slot: a.v }).c.call(PID, SAVE, undefined)).toEqual({ status: 200, headers: {}, size: 5 });
    expect(Buffer.concat(a.s.wrote).toString()).toBe("hello");
    expect(a.s.done).toEqual([5]);
    expect(a.s.failed).toEqual([]);
  });
  it("a media path takes a resource name with + = and slashes; only with media: true, and never a dot segment", async () => {
    const a = slot();
    const w = cc({ slot: a.v });
    expect(await w.c.call(PID, { ...SAVE, path: "media/ab/c+d=e" }, undefined)).toEqual({ status: 200, headers: {}, size: 5 });
    expect(w.sent.map((r) => (r as { path: string }).path)).toEqual(["media/ab/c+d=e"]);
    for (const p of [{ ...SAVE, path: "media/../x+y" }, { ...SAVE, path: "media/a+b/" }, { ...SAVE, path: "media/a%2Bb" }, { ...SAVE, path: "medi/a+b" }]) {
      expect(await cc({ slot: slot().v }).c.call(PID, p, undefined), p.path).toEqual({ error: { code: "bad_params" } });
    }
    const scope = { bindingId: "b-S", channelId: "chat" };
    expect(await cc().c.call(PID, { method: "GET", path: "media/a+b" }, scope)).toEqual({ error: { code: "bad_params" } });
    expect(await cc().c.call(PID, { method: "GET", path: "media/a+b", media: true }, scope)).toEqual({ status: 200, headers: {}, body: Buffer.from("hello").toString("base64") });
  });
  it("without the saveSlot dep: not_shared; the slot's answer codes are passed on", async () => {
    expect(await cc({ noSlot: true }).c.call(PID, SAVE, undefined)).toEqual({ error: { code: "not_shared" } });
    expect(await cc({ slot: "revoked" }).c.call(PID, SAVE, undefined)).toEqual({ error: { code: "revoked" } });
  });
  it("an own-mode slot fails the slot and never calls the cloud", async () => {
    const a = slot();
    const w = cc({ slot: a.v, shared: false });
    expect(await w.c.call(PID, SAVE, undefined)).toEqual({ error: { code: "not_shared" } });
    expect(a.s.failed).toEqual(["fetch_failed"]);
    expect(w.sent).toEqual([]);
  });
  it("a slot cut while the cloud answered is revoked, and nothing is written", async () => {
    const a = slot({ aborted: true });
    expect(await cc({ slot: a.v }).c.call(PID, SAVE, undefined)).toEqual({ error: { code: "revoked" } });
    expect(a.s.failed).toEqual(["revoked"]);
    expect(a.s.wrote).toEqual([]);
  });
  it("over the slot's cap: too_large, nothing written", async () => {
    const a = slot({ maxBytes: 4 });
    expect(await cc({ slot: a.v }).c.call(PID, SAVE, undefined)).toEqual({ error: { code: "too_large" } });
    expect(a.s.failed).toEqual(["too_large"]);
    expect(a.s.wrote).toEqual([]);
  });
  it("over the 10 MB media cap even with a larger slot: too_large", async () => {
    const a = slot({ maxBytes: L.mediaBytes * 2 });
    const big = Buffer.alloc(L.mediaBytes + 1).toString("base64");
    expect(await cc({ slot: a.v, answer: () => ({ kind: "ok", status: 200, headers: {}, body: big }) }).c.call(PID, SAVE, undefined)).toEqual({ error: { code: "too_large" } });
    expect(a.s.wrote).toEqual([]);
  });
  it("saved bytes count toward the media day: past 50 MB the next saveTo is rate_limited and fails its slot", async () => {
    const chunk = Buffer.alloc(L.mediaBytes).toString("base64");
    let t = 1_800_000_000_000;
    const slots = Array.from({ length: 7 }, () => slot({ maxBytes: L.mediaBytes }));
    let i = 0;
    const c = createCloudCall({
      sharedBinding: () => SHARED,
      send: async () => ({ kind: "ok", status: 200, headers: {}, body: chunk }),
      nowMs: () => (t += 61_000 / 5),
      audit: () => {},
      saveSlot: () => slots[i++]!.v,
    });
    const answers: unknown[] = [];
    for (let k = 0; k < 6; k++) answers.push(await c.call(PID, SAVE, undefined));
    expect(answers.slice(0, 5).every((a) => (a as { size?: number }).size === L.mediaBytes)).toBe(true);
    expect(answers[5]).toEqual({ error: { code: "rate_limited" } });
    expect(slots[5]!.s.failed).toEqual(["fetch_failed"]);
  });
});
