// [automapal-orcie-be-4] Q164 (RULING #9425): `cloud.call`'s `upload` takes exactly one of `data` (base64) or `fileRef`, plus
// `content_type`. Core opens a fileRef with the resolver `fetch`'s `bodyFile` uses (channel-files-out `open`, the real one here),
// so only a ref this reply was given on this binding is taken; any other is `file_scope` (RULING #9427). The 10 MB cap is on the file's size,
// and its bytes count toward the 50 MB a day. The cloud gets the file as `data`, never the ref.
import { describe, expect, it } from "vitest";
import { PLUGIN_CLOUD_CALL_LIMITS as L, type PluginCloudCallWire } from "@orcie/contract";
import { createChannelFilesOut, type ChannelFileOk } from "../../src/domain/channel-files-out.js";
import { createCloudCall, type CloudCallSend, type SharedBinding } from "../../src/domain/cloud-call.js";
import type { ChannelBindingRow } from "../../src/ports.js";

const SCOPE = { bindingId: "b1", channelId: "chat" };
const SHARED: SharedBinding = { provider: "google", space: "spaces/AAA", bindingRef: "bref_1" };
const PATH = "spaces/AAA/attachments:upload";

function world(o: { on?: () => boolean; withOpen?: boolean; send?: (req: PluginCloudCallWire, cut: (bindingId: string) => void) => Promise<CloudCallSend> } = {}) {
  const stored = new Map<string, Buffer>();
  let n = 0;
  const out = createChannelFilesOut({
    settings: () => undefined, manifestOut: () => true, file: () => undefined, holdsSecret: () => false, now: () => 0,
    read: (id) => stored.get(id), on: () => (o.on ? o.on() : true), random: () => `cf_${++n}`,
  });
  /** A `channel.reply` file: stored, and a ref issued to this plugin's binding for one reply. */
  const give = (bytes: Buffer, opts: { pluginId?: string; bindingId?: string; cap?: number } = {}) => {
    const fileId = `f${stored.size + 1}`;
    stored.set(fileId, bytes);
    const f: ChannelFileOk = { fileId, name: "a.png", size: bytes.byteLength, contentType: "image/png", cap: opts.cap ?? 2 * L.mediaBytes };
    const b = { pluginId: opts.pluginId ?? "chat", bindingId: opts.bindingId ?? SCOPE.bindingId } as ChannelBindingRow;
    return out.issue(b, "reply-1", [f])[0]!.fileRef;
  };
  const sent: PluginCloudCallWire[] = [];
  const audits: string[] = [];
  let now = 1_800_000_000_000;
  const c = createCloudCall({
    sharedBinding: () => SHARED,
    send: async (_b, req) => { sent.push(req); return o.send ? o.send(req, (id) => out.cut(id)) : { kind: "ok", status: 200, headers: {}, body: "{}" }; },
    nowMs: () => now,
    audit: (_k, d) => { audits.push(d); },
    ...(o.withOpen === false ? {} : { openFile: (pid: string, scope: { readonly bindingId: string } | undefined, ref: string) => out.open(pid, scope, ref) }),
  });
  const up = (fileRef: string, extra: Record<string, unknown> = {}) => c.call("chat", { method: "POST", path: PATH, upload: { content_type: "image/png", fileRef, ...extra } }, SCOPE);
  return { give, up, call: (p: unknown) => c.call("chat", p, SCOPE), sent, audits, running: () => out.running(), tick: (ms: number) => { now += ms; } };
}

describe("Q164 cloud.call upload by fileRef [automapal-orcie-be-4]", () => {
  it("a ref this reply was given sends the file's bytes as base64 data, never the ref, and frees the transfer", async () => {
    const w = world();
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253]);
    const r = await w.up(w.give(bytes));
    expect(r).toEqual({ status: 200, headers: {}, body: "{}" });
    expect(w.sent).toEqual([{ method: "POST", path: PATH, upload: { content_type: "image/png", data: bytes.toString("base64") } }]);
    expect(JSON.stringify(w.sent)).not.toContain("cf_");
    expect(w.running()).toBe(0);
    expect(w.audits).toEqual(["POST spaces/{}/attachments:upload 200"]);
  });

  it("an unknown ref is file_scope, and nothing is sent", async () => {
    const w = world();
    w.give(Buffer.alloc(5));
    expect(await w.up("cf_nope")).toEqual({ error: { code: "file_scope" } });
    expect(w.sent).toEqual([]);
  });

  it("a ref given to another plugin, or another binding, is file_scope too", async () => {
    const w = world();
    expect(await w.up(w.give(Buffer.alloc(5), { pluginId: "other" }))).toEqual({ error: { code: "file_scope" } });
    expect(await w.up(w.give(Buffer.alloc(5), { bindingId: "b2" }))).toEqual({ error: { code: "file_scope" } });
    expect(w.audits).toEqual(["POST spaces/{}/attachments:upload file_scope", "POST spaces/{}/attachments:upload file_scope"]);
    expect(w.sent).toEqual([]);
  });

  it("without a resolver wired, a fileRef is file_scope", async () => {
    const w = world({ withOpen: false });
    expect(await w.up("cf_1")).toEqual({ error: { code: "file_scope" } });
    expect(w.sent).toEqual([]);
  });

  it("both data and fileRef, or neither, is bad_params; so is a fileRef that isn't a ref string", async () => {
    const w = world();
    const ref = w.give(Buffer.alloc(5));
    expect(await w.up(ref, { data: Buffer.alloc(5).toString("base64") })).toEqual({ error: { code: "bad_params" } });
    expect(await w.call({ method: "POST", path: PATH, upload: { content_type: "image/png" } })).toEqual({ error: { code: "bad_params" } });
    for (const bad of [42, "", "../x", "a".repeat(129), null]) expect(await w.up(bad as string)).toEqual({ error: { code: "bad_params" } });
    expect(await w.call({ method: "POST", path: PATH, upload: { fileRef: ref } })).toEqual({ error: { code: "bad_params" } }); // content_type still required
    expect(w.sent).toEqual([]);
  });

  it("a file over the 10 MB cap is too_large, and nothing is sent; exactly 10 MB goes", async () => {
    const w = world();
    expect(await w.up(w.give(Buffer.alloc(L.mediaBytes + 1)))).toEqual({ error: { code: "too_large" } });
    expect(w.sent).toEqual([]);
    expect(w.running()).toBe(0);
    expect(await w.up(w.give(Buffer.alloc(L.mediaBytes)))).toHaveProperty("status", 200);
    expect(w.sent).toHaveLength(1);
  });

  it("a file over the binding's own cap is too_large (the resolver's refusal)", async () => {
    const w = world();
    expect(await w.up(w.give(Buffer.alloc(100), { cap: 99 }))).toEqual({ error: { code: "too_large" } });
    expect(w.sent).toEqual([]);
  });

  it("the file's bytes count toward the 50 MB a day", async () => {
    const w = world();
    const per = L.mediaBytes;
    const fits = Math.floor(L.mediaBytesPerDay / per);
    for (let i = 0; i < fits; i++) expect(await w.up(w.give(Buffer.alloc(per)))).toHaveProperty("status", 200);
    expect(await w.up(w.give(Buffer.alloc(per)))).toEqual({ error: { code: "rate_limited" } });
    expect(w.sent).toHaveLength(fits);
    expect(w.running()).toBe(0);
    w.tick(86_400_000);
    expect(await w.up(w.give(Buffer.alloc(per)))).toHaveProperty("status", 200);
  });

  it("a revoked binding is revoked, before and during the send", async () => {
    let on = true;
    const w = world({ on: () => on });
    const ref = w.give(Buffer.alloc(5));
    on = false;
    expect(await w.up(ref)).toEqual({ error: { code: "revoked" } });
    expect(w.sent).toEqual([]);
    // Revoked while the cloud is asked: the transfer's signal is aborted, and the answer is revoked, not the cloud's 200.
    const w2 = world({ send: async (_req, cut) => { cut(SCOPE.bindingId); return { kind: "ok", status: 200, headers: {}, body: "{}" }; } });
    expect(await w2.up(w2.give(Buffer.alloc(5)))).toEqual({ error: { code: "revoked" } });
    expect(w2.sent).toHaveLength(1);
    expect(w2.audits).toEqual(["POST spaces/{}/attachments:upload revoked"]);
  });

  it("a cloud refusal comes back as it is, and the transfer is still freed", async () => {
    const w = world({ send: async () => ({ kind: "error", code: "cloud_refused" }) });
    expect(await w.up(w.give(Buffer.alloc(5)))).toEqual({ error: { code: "cloud_refused" } });
    expect(w.running()).toBe(0);
  });

  it("an upload by data still works as in Q163", async () => {
    const w = world();
    const data = Buffer.alloc(9, 3).toString("base64");
    expect(await w.call({ method: "POST", path: PATH, upload: { content_type: "image/png", data } })).toHaveProperty("status", 200);
    expect(w.sent).toEqual([{ method: "POST", path: PATH, upload: { content_type: "image/png", data } }]);
  });
});
