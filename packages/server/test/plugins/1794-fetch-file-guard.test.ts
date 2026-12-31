// #1794 slice 1 [automapal-orcie-be-2]: the contract now names fetch saveTo, bodyFile and multipart (d1794-channel-files.md §3.2, §6),
// but the host does not carry files until slice 2. Until then each is refused bad_request, before anything goes on the wire.
// Slice 2 [automapal-orcie-be-4]: saveTo is carried now (1794-s2-fetch-save.test.ts); a saveTo that isn't a saveRef string is still
// bad_request. Slice 3 [automapal-orcie-be]: bodyFile and multipart now work when the fetch has a files port (1794-s3-outbound.test.ts);
// without one, as here, they stay bad_request.
import { describe, expect, it } from "vitest";
import { createPluginFetch, PluginFetchError, type PluginFetchOptions } from "../../src/adapters/plugin-fetch.js";
import type { AuditEvent } from "../../src/ports.js";

function make() {
  const sent: string[] = [];
  const request: NonNullable<PluginFetchOptions["request"]> = async (_a, u) => { sent.push(u.href); return new Response("ok", { status: 200 }); };
  const f = createPluginFetch({
    pluginId: "acme-chat",
    grants: { net: ["api.acme.example"], secrets: [] },
    secretValue: () => undefined,
    resolve: async () => ["93.184.216.34"],
    audit: { record: (_e: AuditEvent) => undefined, recent: () => [], page: () => [] },
    own: new Set<string>(), request,
  });
  return { f, sent };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PluginFetchError ? e.code : `other: ${String(e)}`; } };

describe("fetch file fields without a files port", () => {
  it("refuses a saveTo no channel.file_get gave out as save_used and sends nothing", async () => {
    const { f, sent } = make();
    expect(await code(f({ url: "https://api.acme.example/x", method: "GET", saveTo: "s_1" }))).toBe("save_used");
    expect(sent).toEqual([]);
  });
  it.each([
    ["bodyFile", { method: "PUT", bodyFile: "f_1" }],
    ["multipart", { method: "POST", multipart: [{ name: "file", fileRef: "f_1", filename: "a.png" }] }],
    ["an empty multipart", { method: "POST", multipart: [] }],
    ["a null saveTo", { method: "GET", saveTo: null }],
  ])("refuses %s as bad_request and sends nothing", async (_n, extra) => {
    const { f, sent } = make();
    expect(await code(f({ url: "https://api.acme.example/x", ...extra } as never))).toBe("bad_request");
    expect(sent).toEqual([]);
  });
  it("still sends a plain fetch", async () => {
    const { f, sent } = make();
    expect(await code(f({ url: "https://api.acme.example/x", method: "GET" }))).toBe("ok");
    expect(sent).toHaveLength(1);
  });
});

// [automapal-orcie-fe-2] d1794 §3.2: saveTo never comes with a file body. With both ports present, only that check refuses it.
describe("fetch saveTo with a file body, with both ports", () => {
  function both() {
    const sent: string[] = [];
    const opened: string[] = [];
    const slots: string[] = [];
    const request: NonNullable<PluginFetchOptions["request"]> = async (_a, u) => { sent.push(u.href); return new Response("ok", { status: 200 }); };
    const f = createPluginFetch({
      pluginId: "acme-chat",
      grants: { net: ["api.acme.example"], secrets: [] },
      secretValue: () => undefined,
      resolve: async () => ["93.184.216.34"],
      audit: { record: (_e: AuditEvent) => undefined, recent: () => [], page: () => [] },
      own: new Set<string>(), request,
      saveSlot: (ref) => {
        slots.push(ref);
        return { bindingId: "b1", channelId: "chat", maxBytes: 1024, signal: new AbortController().signal, write: () => undefined, done: () => undefined, fail: () => undefined };
      },
      files: { open: (_s, ref) => { opened.push(ref); return { bytes: Buffer.from("png"), contentType: "image/png", signal: new AbortController().signal, done: () => undefined }; } },
    });
    return { f, sent, opened, slots };
  }
  it.each([
    ["saveTo + bodyFile", { method: "PUT", saveTo: "s_1", bodyFile: "f_1" }],
    ["saveTo + multipart", { method: "POST", saveTo: "s_1", multipart: [{ name: "file", fileRef: "f_1", filename: "a.png" }] }],
  ])("refuses %s as bad_request before taking the slot or opening the file", async (_n, extra) => {
    const { f, sent, opened, slots } = both();
    expect(await code(f({ url: "https://api.acme.example/x", ...extra } as never))).toBe("bad_request");
    expect({ sent, opened, slots }).toEqual({ sent: [], opened: [], slots: [] });
  });
  it("still sends a bodyFile without saveTo", async () => {
    const { f, sent, opened } = both();
    expect(await code(f({ url: "https://api.acme.example/x", method: "PUT", bodyFile: "f_1" } as never))).toBe("ok");
    expect({ sent: sent.length, opened }).toEqual({ sent: 1, opened: ["f_1"] });
  });
});
