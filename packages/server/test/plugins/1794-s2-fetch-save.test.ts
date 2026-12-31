// #1794 slice 2 [automapal-orcie-be-4]: a plugin `fetch` with `saveTo` (docs/design/d1794-channel-files.md §3.2, §10 item 2). The
// bytes go to the saveRef's slot, never back to the plugin; cap+1 stops with too_large and nothing is kept; a saveRef is one-use and
// fills only its own binding's slots; a revoked binding is refused; the audit names the saved size.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPluginFetch, PluginFetchError, type PluginFetchOptions, type PluginFetchSaveSlot } from "../../src/adapters/plugin-fetch.js";
import type { AuditEvent } from "../../src/ports.js";

type Sent = { url: string; headers: Record<string, string> };
interface Sink { slot: PluginFetchSaveSlot; got: number[]; done?: number; failed?: string; cut: AbortController }

function sink(bindingId: string, channelId: string, maxBytes: number): Sink {
  const cut = new AbortController();
  const s: Sink = {
    got: [], cut,
    slot: {
      bindingId, channelId, maxBytes, signal: cut.signal,
      write: (c) => { s.got.push(...c); },
      done: (n) => { s.done = n; },
      fail: (c) => { s.failed = c; s.got = []; },
    },
  };
  return s;
}

function make(reply: () => Response = () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "image/png" } })) {
  const lines: string[] = [];
  const sent: Sent[] = [];
  const refs = new Map<string, Sink | "revoked">();
  const signals: AbortSignal[] = [];
  const request: NonNullable<PluginFetchOptions["request"]> = async (_a, u, init) => {
    sent.push({ url: u.href, headers: { ...(init.headers ?? {}) } });
    if (init.signal) signals.push(init.signal);
    return reply();
  };
  const values: Record<string, string> = { "b-A:TOKEN": "token-of-A", "b-B:TOKEN": "token-of-B" };
  const f = createPluginFetch({
    pluginId: "acme-chat",
    grants: { net: ["files.acme.example"], secrets: [] },
    secretValue: () => undefined,
    resolve: async () => ["93.184.216.34"],
    audit: { record: (e: AuditEvent) => { lines.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] },
    own: new Set<string>(), request,
    bindingSlots: { chat: [{ name: "TOKEN", hosts: ["files.acme.example"] }] },
    // The binding in flight is B; a saveTo must still use its own saveRef's binding.
    bindingScope: () => ({ bindingId: "b-B", channelId: "chat" }),
    bindingSecretValue: (bid, name) => values[`${bid}:${name}`],
    saveSlot: (ref) => { const s = refs.get(ref); if (s === undefined) return "save_used"; refs.delete(ref); return s === "revoked" ? "revoked" : s.slot; },
  });
  return { f, lines, sent, refs, signals };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PluginFetchError ? e.code : `other: ${String(e)}`; } };
const URL_ = "https://files.acme.example/f/1";

afterEach(() => { vi.useRealTimers(); });

describe("#1794 s2: fetch saveTo", () => {
  it("streams the bytes to the slot and answers status, headers and size with no body", async () => {
    const { f, refs, lines } = make();
    const s = sink("b-A", "chat", 100);
    refs.set("r1", s);
    const r = await f({ url: URL_, method: "GET", saveTo: "r1" });
    expect(r).toEqual({ status: 200, headers: { "content-type": "image/png" }, size: 4 });
    expect("body" in r).toBe(false);
    expect(s.got).toEqual([1, 2, 3, 4]);
    expect(s.done).toBe(4);
    expect(s.failed).toBeUndefined();
    expect(lines.at(-1)).toMatch(/^plugin\.fetch acme-chat GET files\.acme\.example 200 \d+ save 4$/);
    expect(lines.join("\n")).not.toContain("r1");
  });

  it("stops at cap+1 with too_large and keeps nothing", async () => {
    const { f, refs } = make(() => new Response(new Uint8Array(11), { status: 200 }));
    const s = sink("b-A", "chat", 10);
    refs.set("r1", s);
    expect(await code(f({ url: URL_, method: "GET", saveTo: "r1" }))).toBe("too_large");
    expect(s.failed).toBe("too_large");
    expect(s.done).toBeUndefined();
    expect(s.got).toEqual([]);
  });

  it("keeps exactly the cap", async () => {
    const { f, refs } = make(() => new Response(new Uint8Array(10), { status: 200 }));
    const s = sink("b-A", "chat", 10);
    refs.set("r1", s);
    expect(await f({ url: URL_, method: "GET", saveTo: "r1" })).toMatchObject({ size: 10 });
    expect(s.done).toBe(10);
  });

  it("a saveRef is one-use: the second fetch is save_used and sends nothing; an unknown ref too", async () => {
    const { f, refs, sent, lines } = make();
    refs.set("r1", sink("b-A", "chat", 100));
    expect(await code(f({ url: URL_, method: "GET", saveTo: "r1" }))).toBe("ok");
    expect(await code(f({ url: URL_, method: "GET", saveTo: "r1" }))).toBe("save_used");
    expect(await code(f({ url: URL_, method: "GET", saveTo: "nope" }))).toBe("save_used");
    expect(sent).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("plugin.refused"))).toEqual(["plugin.refused acme-chat save_used", "plugin.refused acme-chat save_used"]);
  });

  it("a saveRef fills its own binding's slot even while another binding is in scope", async () => {
    const { f, refs, sent } = make();
    refs.set("r1", sink("b-A", "chat", 100));
    await f({ url: URL_, method: "GET", headers: { authorization: "Bearer {{secret:TOKEN}}" }, saveTo: "r1" });
    expect(sent[0]!.headers.authorization).toBe("Bearer token-of-A");
  });

  it("A's saveRef can't fill a slot of another channel: secret_scope, the slot fails, nothing is sent", async () => {
    const { f, refs, sent } = make();
    const s = sink("b-A", "other-channel", 100);
    refs.set("r1", s);
    expect(await code(f({ url: URL_, method: "GET", headers: { authorization: "Bearer {{secret:TOKEN}}" }, saveTo: "r1" }))).toBe("secret_scope");
    expect(sent).toEqual([]);
    expect(s.failed).toBe("fetch_failed");
  });

  it("a revoked binding's saveRef is refused revoked", async () => {
    const { f, refs, sent } = make();
    refs.set("r1", "revoked");
    expect(await code(f({ url: URL_, method: "GET", saveTo: "r1" }))).toBe("revoked");
    expect(sent).toEqual([]);
  });

  it("lead #8249: the slot's signal mid-download aborts the vendor request; the call is revoked and nothing is kept", async () => {
    let cancelled = false;
    const { f, refs, signals } = make(() => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 2])); }, cancel() { cancelled = true; } }), { status: 200 }));
    const s = sink("b-A", "chat", 1000);
    refs.set("r1", s);
    const p = code(f({ url: URL_, method: "GET", saveTo: "r1" }));
    for (let i = 0; i < 50 && s.got.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(s.got).toEqual([1, 2]);
    expect(signals[0]!.aborted).toBe(false);
    s.cut.abort(); // the binding is revoked while the body is still coming
    expect(signals[0]!.aborted).toBe(true);
    expect(await p).toBe("revoked");
    expect(s.done).toBeUndefined();
    expect(s.failed).toBe("revoked");
    expect(cancelled).toBe(true); // the body is cut, not read to its end
  });

  it("a slot already cut sends nothing to keep: revoked", async () => {
    const { f, refs, signals } = make();
    const s = sink("b-A", "chat", 1000);
    s.cut.abort();
    refs.set("r1", s);
    expect(await code(f({ url: URL_, method: "GET", saveTo: "r1" }))).toBe("revoked");
    expect(signals).toEqual([]);
    expect(s.done).toBeUndefined();
  });

  it("a non-2xx saves nothing and fails the slot", async () => {
    const { f, refs, lines } = make(() => new Response("nope", { status: 404 }));
    const s = sink("b-A", "chat", 100);
    refs.set("r1", s);
    expect(await f({ url: URL_, method: "GET", saveTo: "r1" })).toMatchObject({ status: 404, size: 0 });
    expect(s.failed).toBe("fetch_failed");
    expect(s.got).toEqual([]);
    expect(lines.at(-1)).toMatch(/ 404 \d+ save 0$/);
  });

  it("the guard still applies: an ungranted host is refused and the slot fails", async () => {
    const { f, refs, sent } = make();
    const s = sink("b-A", "chat", 100);
    refs.set("r1", s);
    expect(await code(f({ url: "https://evil.example/x", method: "GET", saveTo: "r1" }))).toBe("host_not_granted");
    expect(sent).toEqual([]);
    expect(s.failed).toBe("fetch_failed");
  });

  it.each([
    ["an empty saveTo", { saveTo: "" }],
    ["a number saveTo", { saveTo: 7 }],
    ["a saveTo with a body", { saveTo: "r1", body: "x", method: "POST" }],
  ])("refuses %s as bad_request", async (_n, extra) => {
    const { f, refs, sent } = make();
    refs.set("r1", sink("b-A", "chat", 100));
    expect(await code(f({ url: URL_, method: "GET", ...extra } as never))).toBe("bad_request");
    expect(sent).toEqual([]);
  });

  it("a saveTo transfer gets 60 s, not 10 s", async () => {
    vi.useFakeTimers();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const { f, refs } = make(() => new Response(new ReadableStream<Uint8Array>({ start: (c) => { body = c; } }), { status: 200 }));
    const s = sink("b-A", "chat", 100);
    refs.set("r1", s);
    const p = code(f({ url: URL_, method: "GET", saveTo: "r1" }));
    await vi.advanceTimersByTimeAsync(30_000);
    body.enqueue(new Uint8Array([9]));
    await vi.advanceTimersByTimeAsync(20_000);
    body.close();
    expect(await p).toBe("ok");
    expect(s.done).toBe(1);
    const s2 = sink("b-A", "chat", 100);
    let body2!: ReadableStreamDefaultController<Uint8Array>;
    const m = make(() => new Response(new ReadableStream<Uint8Array>({ start: (c) => { body2 = c; } }), { status: 200 }));
    m.refs.set("r2", s2);
    const p2 = code(m.f({ url: URL_, method: "GET", saveTo: "r2" }));
    await vi.advanceTimersByTimeAsync(60_001);
    expect(await p2).toBe("timeout");
    expect(body2).toBeDefined();
    expect(s2.failed).toBe("fetch_failed");
  });
});
