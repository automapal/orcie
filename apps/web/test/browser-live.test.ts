import { describe, expect, it, vi } from "vitest";
import { RfbInputGate } from "../src/browser/rfb-gate";
import { GatedChannel, LIVE_CONNECT_MS, LIVE_FIRST_FRAME_MS, startLive, type LiveStatus, type RfbCtor, type SocketLike } from "../src/browser/live";
import { normalizeBrowserState } from "../src/browser/state";
import { applyEvent, initialState } from "../src/stream-state";

// B3's page half: the input gate, the live view's fallbacks, and the stream state. The server enforces the same input rule.

const HS = Uint8Array.from([..."RFB 003.008\n"].map((c) => c.charCodeAt(0)).concat([1, 1])); // version, security None, ClientInit
const KEY = (down: 0 | 1, k = 0x61) => Uint8Array.of(4, down, 0, 0, 0, 0, 0, k);
const PTR = (buttons: number) => Uint8Array.of(5, buttons, 0, 10, 0, 20);
const CUT = Uint8Array.of(6, 0, 0, 0, 0, 0, 0, 1, 0x61);
const FUR = Uint8Array.of(3, 0, 0, 0, 0, 0, 4, 0, 3, 0);
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const types = (b: Uint8Array) => { const out: number[] = []; let i = 0; while (i < b.length) { const t = b[i]!; out.push(t); i += t === 3 ? 10 : t === 4 ? 8 : t === 5 ? 6 : t === 6 ? 9 : b.length; } return out; };

class FakeSocket implements SocketLike {
  binaryType = "blob"; protocol = "binary"; readyState = 1;
  onopen: ((e: Event) => void) | null = null; onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null; onclose: ((e: CloseEvent) => void) | null = null;
  sent: Uint8Array[] = [];
  send(d: Uint8Array) { this.sent.push(Uint8Array.from(d)); }
  close() { this.readyState = 3; }
  get all() { return cat(...this.sent); }
}

describe("RfbInputGate (B3)", () => {
  it("sends no key, pointer or clipboard message while the agent holds control; view messages always pass", () => {
    const g = new RfbInputGate();
    expect([...g.push(HS)]).toEqual([...HS]);
    expect(types(g.push(cat(KEY(1), FUR, PTR(1), CUT)))).toEqual([3]);
    g.holding = true;
    expect(types(g.push(cat(KEY(1), PTR(1), CUT)))).toEqual([4, 5, 6]);
  });
  it("reassembles a message split across sends", () => {
    const g = new RfbInputGate(); g.push(HS); g.holding = true;
    expect(g.push(KEY(1).subarray(0, 3)).length).toBe(0);
    expect(types(g.push(KEY(1).subarray(3)))).toEqual([4]);
  });
  it("releaseAll gives key-ups for held keys and a button-up, then nothing", () => {
    const g = new RfbInputGate(); g.push(HS); g.holding = true;
    g.push(cat(KEY(1, 0x61), KEY(1, 0x62), KEY(0, 0x62), PTR(1)));
    const up = g.releaseAll();
    expect([...up]).toEqual([...KEY(0, 0x61), 5, 0, 0, 10, 0, 20]);
    expect(g.releaseAll().length).toBe(0);
  });
});

describe("GatedChannel (B3)", () => {
  it("on hand-back sends key-ups first, then drops everything typed after", () => {
    const ws = new FakeSocket(); const ch = new GatedChannel(ws);
    ch.send(HS); ch.setHolding(true); ch.send(KEY(1)); ws.sent = [];
    ch.setHolding(false);
    expect([...ws.all]).toEqual([...KEY(0)]); // the key the owner was holding goes up before control leaves
    ch.send(cat(KEY(1, 0x63), PTR(0), FUR));
    expect(types(ws.all.subarray(8))).toEqual([3]); // queued input after hand-back is dropped
  });
  it("noVNC's channel contract: binaryType arraybuffer, protocol and readyState from the socket, close code kept", () => {
    const ws = new FakeSocket(); const ch = new GatedChannel(ws);
    expect(ws.binaryType).toBe("arraybuffer");
    expect(ch.protocol).toBe("binary"); expect(ch.readyState).toBe(1);
    const onclose = vi.fn(); ch.onclose = onclose;
    ws.onclose?.({ code: 4001 } as CloseEvent);
    expect(ch.closeCode).toBe(4001); expect(onclose).toHaveBeenCalled();
  });
});

function harness() {
  const timers: Array<{ fn: () => void; ms: number; on: boolean }> = [];
  const listeners: Record<string, (e: Event & { detail?: { clean?: boolean } }) => void> = {};
  let channel: GatedChannel | undefined; let ws: FakeSocket | undefined;
  const rfb = { viewOnly: true, scaleViewport: false, background: "", focusOnClick: false, disconnect: vi.fn(), addEventListener: (t: string, fn: (e: Event) => void) => { listeners[t] = fn; } };
  const Rfb = vi.fn(function (this: unknown, _t: HTMLElement, c: GatedChannel) { channel = c; return rfb; }) as unknown as RfbCtor;
  const statuses: LiveStatus[] = [];
  const h = startLive(document.createElement("div"), "/api/agents/a_1/browser/live", false, (s) => statuses.push(s), {
    loadRfb: async () => Rfb,
    openSocket: () => (ws = new FakeSocket()),
    setTimer: (fn, ms) => { const t = { fn, ms, on: true }; timers.push(t); return t; },
    clearTimer: (t) => { (t as { on: boolean }).on = false; },
  });
  const fire = (ms: number) => { for (const t of timers.filter((x) => x.on && x.ms === ms)) { t.on = false; t.fn(); } };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { h, rfb, listeners, statuses, fire, flush, get channel() { return channel!; }, get ws() { return ws!; } };
}

describe("startLive (B3, timeouts from legacy/import @ 6e5c523 web/app.js)", () => {
  it("no answer in 10 s falls back to screenshots", async () => {
    const x = harness(); await x.flush();
    expect(x.rfb.viewOnly).toBe(true);
    x.fire(LIVE_CONNECT_MS);
    expect(x.statuses.at(-1)).toEqual({ kind: "shots", why: "no answer in 10 seconds" });
    expect(x.rfb.disconnect).toHaveBeenCalled();
  });
  it("connected but no picture in 8 s falls back; a picture first makes it live and cancels that", async () => {
    const a = harness(); await a.flush();
    a.listeners["connect"]!(new Event("connect"));
    expect(a.statuses.at(-1)).toEqual({ kind: "waiting" });
    a.fire(LIVE_FIRST_FRAME_MS);
    expect(a.statuses.at(-1)?.kind).toBe("shots");
    const b = harness(); await b.flush();
    b.listeners["connect"]!(new Event("connect"));
    b.ws.onmessage?.({ data: new ArrayBuffer(4) } as MessageEvent);
    expect(b.statuses.at(-1)).toEqual({ kind: "live" });
    b.fire(LIVE_FIRST_FRAME_MS);
    expect(b.statuses.at(-1)).toEqual({ kind: "live" });
  });
  it("a newer view of the same browser (close 4001) shows replaced, not screenshots", async () => {
    const x = harness(); await x.flush();
    x.listeners["connect"]!(new Event("connect"));
    x.ws.onclose?.({ code: 4001 } as CloseEvent);
    x.listeners["disconnect"]!(Object.assign(new Event("disconnect"), { detail: { clean: true } }));
    expect(x.statuses.at(-1)).toEqual({ kind: "replaced" });
  });
  it("setHolding flips noVNC's view-only and the gate; stop sends key-ups and disconnects", async () => {
    const x = harness(); await x.flush();
    x.h.setHolding(true);
    expect(x.rfb.viewOnly).toBe(false);
    x.channel.send(HS); x.channel.send(KEY(1)); x.ws.sent = [];
    x.h.stop();
    expect([...x.ws.all]).toEqual([...KEY(0)]);
    expect(x.rfb.disconnect).toHaveBeenCalled();
  });
});

describe("browser state (B3)", () => {
  it("rebuilds the event's state field by field; untrusted text is cleaned and cut", () => {
    const s = normalizeBrowserState({ active: true, holder: "owner", since: "2026-12-05T10:00:00Z", helpPending: true, helpReason: "log\u202ein\n" + "x".repeat(600), host: "example.com", title: "<b>Hi</b>", session: 3, extra: "dropped" });
    expect(s).toMatchObject({ active: true, holder: "owner", helpPending: true, host: "example.com", title: "<b>Hi</b>", session: 3 });
    expect(s!.helpReason!.length).toBe(500);
    expect(s!.helpReason!.startsWith("log in x")).toBe(true); // bidi and control characters become spaces
    expect(s).not.toHaveProperty("extra");
    expect(normalizeBrowserState({ holder: "human" })).toBeUndefined();
    expect(normalizeBrowserState({ holder: "agent", host: "https://x/y?token=1" })!.host).toBeUndefined();
  });
  it("the owner stream keeps each agent's latest browser state", () => {
    let st = initialState();
    st = applyEvent(st, { id: 1, type: "browser", agentId: "a_1", state: { active: true, holder: "agent", since: "2026-12-05T10:00:00Z", helpPending: false, session: 1 } } as never);
    expect(st.browsers?.["a_1"]?.active).toBe(true);
    st = applyEvent(st, { id: 2, type: "browser", agentId: "../x", state: { active: true, holder: "agent", since: "", helpPending: false, session: 1 } } as never);
    expect(Object.keys(st.browsers ?? {})).toEqual(["a_1"]);
  });
});

describe("browser text cleaner on the page (widened, same set as the server)", () => {
  it("drops every hidden character the server drops, and keeps visible text", () => {
    for (const h of ["\u00ad", "\u061c", "\u180e", "\u200b", "\u2028", "\u202e", "\u2060", "\u2066", "\ufeff", "\u0085", "\u{e0041}"]) {
      const s = normalizeBrowserState({ active: true, holder: "agent", since: "2026-12-05T10:00:00Z", helpPending: false, title: `Bank${h}login`, session: 1 });
      expect(s?.title, JSON.stringify(h)).toBe("Bank login");
    }
    expect(normalizeBrowserState({ active: true, holder: "agent", since: "2026-12-05T10:00:00Z", helpPending: false, title: "Caf\u00e9 \u6771\u4eac \u{1f600}", session: 1 })?.title).toBe("Caf\u00e9 \u6771\u4eac \u{1f600}");
  });
});
