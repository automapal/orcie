// The live view's connection (agent-browser B3): noVNC over the server's same-origin WebSocket, with the page's input gate in
// between, and a fallback to screenshots when it fails. Behaviour adapted from legacy/import @ 6e5c523 web/app.js (vVnc):
// no answer in 10 s, or no first picture 8 s after connecting, means screenshots instead.
import { RfbInputGate } from "./rfb-gate";
import { BROWSER_LIVE_REPLACED } from "../contract";

export const LIVE_CONNECT_MS = 10_000;
export const LIVE_FIRST_FRAME_MS = 8_000;

/** The subset of a browser WebSocket the channel uses (a fake in tests). */
export interface SocketLike {
  binaryType: string;
  readonly protocol: string;
  readonly readyState: number;
  onopen: ((e: Event) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: Event) => void) | null;
  onclose: ((e: CloseEvent) => void) | null;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

/** What noVNC is given instead of a URL: the real socket behind the input gate. */
export class GatedChannel {
  binaryType = "arraybuffer";
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  readonly gate = new RfbInputGate();
  /** Called for every message from the server (the first one after connecting is the first picture). */
  onServerData: (() => void) | null = null;
  /** The close code from the server, once closed (4001: a newer view replaced this one). */
  closeCode = 0;
  /** The close reason from the server, once closed (#1660 §5: "signed_out" with 1008). */
  closeReason = "";
  constructor(private readonly ws: SocketLike) {
    ws.binaryType = "arraybuffer";
    ws.onopen = (e) => this.onopen?.(e);
    ws.onmessage = (e) => { this.onServerData?.(); this.onmessage?.(e); };
    ws.onerror = (e) => this.onerror?.(e);
    ws.onclose = (e) => { this.closeCode = e.code; this.closeReason = typeof e.reason === "string" ? e.reason : ""; this.onclose?.(e); };
  }
  get protocol(): string { return this.ws.protocol; }
  get readyState(): number { return this.ws.readyState; }
  send(data: ArrayBufferView | ArrayBuffer): void {
    const b = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const out = this.gate.push(b);
    if (out.length) this.ws.send(out);
  }
  /**
   * Opens or closes the gate. Closing first sends key-ups for anything the owner still holds (so the agent never inherits a held
   * Ctrl), then drops all further input; opening lets input through from the next message on.
   */
  setHolding(holding: boolean): void {
    if (!holding && this.gate.holding) {
      const up = this.gate.releaseAll();
      if (up.length && this.ws.readyState === 1) this.ws.send(up);
    }
    this.gate.holding = holding;
  }
  close(code?: number, reason?: string): void { this.ws.close(code, reason); }
}

/** The part of noVNC's RFB class the view uses. */
export interface RfbLike {
  viewOnly: boolean;
  scaleViewport: boolean;
  background: string;
  focusOnClick: boolean;
  qualityLevel: number;
  compressionLevel: number;
  addEventListener(type: string, fn: (e: Event & { detail?: { clean?: boolean } }) => void): void;
  disconnect(): void;
}
export type RfbCtor = new (target: HTMLElement, channel: GatedChannel, options: { shared: boolean }) => RfbLike;

/**
 * Why the live view fell back to screenshots, as a fixed code (#189: the panel words it in the chosen language).
 * load: noVNC couldn't load · connect: the socket couldn't open · start: noVNC couldn't start · noAnswer: no answer in
 * 10 seconds · noPicture: no picture 8 seconds after connecting · refused: the view was refused · closed / dropped: the
 * view closed cleanly / dropped. A stop by the page itself has no reason.
 */
export type LiveFallback = "load" | "connect" | "start" | "noAnswer" | "noPicture" | "refused" | "closed" | "dropped";

export type LiveStatus =
  | { readonly kind: "connecting" }
  | { readonly kind: "waiting" } // connected, no picture yet
  | { readonly kind: "live" }
  | { readonly kind: "shots"; readonly why?: LiveFallback } // fell back to screenshots (no why: the page stopped it)
  | { readonly kind: "replaced" }; // the same view opened somewhere newer (close code 4001)

/** #1660 §5 [automapal-orcie-fe-2]: the server ends a signed-out person's live views with this close; never reconnect on it. */
export const WS_SIGNED_OUT = { code: 1008, reason: "signed_out" } as const;
export const isSignedOutClose = (code: number, reason: string): boolean => code === WS_SIGNED_OUT.code && reason === WS_SIGNED_OUT.reason;

let liveSignedOut: (() => void) | undefined;
/** The app's "go to the sign-in page" (the same as a session-ended 401), for a live view closed as signed out. Returns an undo. */
export function setLiveSignedOut(fn: () => void): () => void {
  liveSignedOut = fn;
  return () => { if (liveSignedOut === fn) liveSignedOut = undefined; };
}

export interface LiveDeps {
  loadRfb: () => Promise<RfbCtor>;
  /** Called when the server closes the view as signed out; defaults to the hook set with setLiveSignedOut. */
  onSignedOut?: () => void;
  openSocket: (url: string) => SocketLike;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export interface LiveHandle {
  setHolding(holding: boolean): void;
  stop(): void;
}

export const defaultLiveDeps: LiveDeps = {
  loadRfb: async () => (await import("@novnc/novnc")).default as unknown as RfbCtor,
  openSocket: (path) => new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`, "binary") as unknown as SocketLike,
};

/** On the public address the picture is coarser and packed harder (bundle ruling, 2026-12-06); locally noVNC's defaults (6 and 2). */
export const LIGHT_STREAM = { qualityLevel: 3, compressionLevel: 6 } as const;

export function startLive(target: HTMLElement, path: string, holding: boolean, onStatus: (s: LiveStatus) => void, deps: LiveDeps = defaultLiveDeps, light = false): LiveHandle {
  const setT = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let stopped = false, done = false, timer: unknown, rfb: RfbLike | undefined, channel: GatedChannel | undefined, held = holding;
  const status = (s: LiveStatus) => { if (!stopped) onStatus(s); };
  const end = (s: LiveStatus) => {
    if (done) return;
    done = true; clearT(timer);
    channel?.setHolding(false);
    try { rfb?.disconnect(); } catch { /* already closed */ }
    rfb = undefined;
    status(s);
  };
  status({ kind: "connecting" });
  void (async () => {
    let Rfb: RfbCtor;
    try { Rfb = await deps.loadRfb(); } catch { end({ kind: "shots", why: "load" }); return; }
    if (stopped || done) return;
    let connected = false, frames = 0;
    try {
      channel = new GatedChannel(deps.openSocket(path));
    } catch { end({ kind: "shots", why: "connect" }); return; }
    channel.setHolding(held);
    channel.onServerData = () => {
      if (!connected || done) return;
      if (++frames === 1) { clearT(timer); status({ kind: "live" }); }
    };
    try {
      rfb = new Rfb(target, channel, { shared: true });
    } catch { end({ kind: "shots", why: "start" }); return; }
    rfb.viewOnly = !held; rfb.scaleViewport = true; rfb.background = "transparent"; rfb.focusOnClick = true;
    if (light) { rfb.qualityLevel = LIGHT_STREAM.qualityLevel; rfb.compressionLevel = LIGHT_STREAM.compressionLevel; }
    timer = setT(() => { if (!connected) end({ kind: "shots", why: "noAnswer" }); }, LIVE_CONNECT_MS);
    rfb.addEventListener("connect", () => {
      if (done) return;
      connected = true; clearT(timer); status({ kind: "waiting" });
      timer = setT(() => { if (frames === 0) end({ kind: "shots", why: "noPicture" }); }, LIVE_FIRST_FRAME_MS);
    });
    rfb.addEventListener("securityfailure", () => end({ kind: "shots", why: "refused" }));
    rfb.addEventListener("disconnect", (e) => {
      rfb = undefined; // already disconnected: calling disconnect() again only logs an error
      if (channel?.closeCode === BROWSER_LIVE_REPLACED) { end({ kind: "replaced" }); return; }
      // #1660 §5: signed out everywhere. No reason, so the panel offers no reconnect; the app shows the sign-in page.
      if (channel && isSignedOutClose(channel.closeCode, channel.closeReason)) { end({ kind: "shots" }); (deps.onSignedOut ?? liveSignedOut)?.(); return; }
      end({ kind: "shots", why: e.detail?.clean ? "closed" : "dropped" });
    });
  })();
  return {
    setHolding(h: boolean) { held = h; channel?.setHolding(h); if (rfb) rfb.viewOnly = !h; },
    stop() { if (stopped) return; stopped = true; end({ kind: "shots" }); },
  };
}
