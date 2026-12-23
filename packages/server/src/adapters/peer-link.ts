// Direct peer links between instances (C2, D44): the peer listener, the dialer, frames, the pairing proof, key pinning, confirm
// and cut. Node's TLS 1.3 with mutual authentication; each side presents a self-signed certificate for its Ed25519 key and
// compares the other side's whole key with the one it pinned before any frame is read. No certificate authority, no session
// tickets or resumption.
import { createHmac, createPublicKey, randomBytes, randomUUID, sign, timingSafeEqual, verify } from "node:crypto";
import { constants as cryptoConstants } from "node:crypto";
import tls, { type TLSSocket } from "node:tls";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import {
  PEER_EXPORTER_LABEL, PEER_LIMITS, PEER_RELAY_NONCE_KEEP_MS, PEER_RELAY_PAIR_FAILS, PEER_RELAY_SKEW_MS, PEER_RELAY_UPGRADE, decodePairingCode,
  encodePairingCode, fromBase64Url, isLoopbackHost, pairingFingerprint, parsePeerAddress, parsePeerRelayAuth, parseRelayAddress, peerAddressText, peerDialText, peerPairText,
  toBase64Url,
  type PairingCodeCreated, type PeerFrame, type PeerView,
} from "@orcie/contract";
import type { AuditLog, Clock } from "../ports.js";
import { allowedExternalHost } from "./http/external-api.js";
import { instanceIdOf, rawEd25519, type PeerIdentity } from "./peer-identity.js";
import type { PeerRow, PeerStore } from "./sqlite-peers.js";

export interface PeerLinkDeps {
  identity: PeerIdentity; name: string; store: PeerStore; audit: AuditLog; clock: Clock;
  /** Where the peer listener may open; undefined: no listener (accepting codes still works). */
  listen?: { host: string; port: number };
  uiPort: number;
  /** Background dialing and pings; off in tests that drive `reconnectNow`. */
  timers?: boolean;
  /**
   * D80, C2 over the relay: this instance's cloud name while its tunnel is up (a code then can carry "relay:<name>"), and how to
   * open an upgraded stream to another name through the relay with the given `orcie-peer-auth` value (undefined: refused).
   */
  relay?: { name(): string | undefined; open(name: string, auth: string): Promise<Duplex | undefined> };
  /** C4: a pairing was cut, by this owner, by the other instance, or because its key changed. Whatever hangs off the pairing goes now. */
  onCut?: (peerId: string) => void;
  /** C4 test 9: a session with this pairing is open (again); what was queued for it can be sent. */
  onSession?: (peerId: string) => void;
  /** C4 test 9: the session with this pairing closed, or a new one is opening (onSession follows): hold what is queued for it. */
  onSessionGone?: (peerId: string) => void;
}
/** What a registered handler gets: the peer pairing the frame came through and the whole frame (untrusted: parse it). */
export interface PeerFrameContext { readonly peerId: string; readonly frame: Readonly<Record<string, unknown>> }
export type PeerFrameHandler = (ctx: PeerFrameContext) => void | Promise<void>;
const FRAME_TYPE = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/;
/** What is shown of a peer's text in the audit: control characters out, at most `n` characters. */
const shown = (raw: unknown, n: number) => String(raw).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").slice(0, n);
/** Frames of a connection that were refused (unknown type) or made their handler fail: at this many it is closed. */
const MAX_BAD_FRAMES = 10;
/** Frames queued behind a slow handler on one connection; past it the connection is closed. */
const MAX_QUEUED_FRAMES = 64;
export type PeerResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string; error: string };

const fail = (status: number, code: string, error: string) => ({ ok: false as const, status, code, error });

/**
 * The other owner's name for their instance is untrusted text: compatibility-normalised, control characters, bidi overrides and
 * zero-width characters removed, spaces collapsed, at most PEER_LIMITS.nameMax; a reserved name gets " (peer)" (spec 04 section 5).
 */
export function cleanPeerName(raw: string): string {
  let s = raw.normalize("NFKC").replace(/[\t\n\r\u2028\u2029]/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
  s = s.slice(0, PEER_LIMITS.nameMax).trim();
  if (!s) return "Unnamed instance";
  if (["user", "system", "owner", "orcie", "you"].includes(s.toLowerCase())) s = `${s} (peer)`;
  return s;
}
const TLS_COMMON = { minVersion: "TLSv1.3" as const, maxVersion: "TLSv1.3" as const };
const keyOf = (s: TLSSocket): Buffer | undefined => {
  try { const c = s.getPeerX509Certificate(); if (!c || c.publicKey.asymmetricKeyType !== "ed25519") return undefined; return rawEd25519(c.publicKey); } catch { return undefined; }
};

interface Conn {
  readonly socket: TLSSocket;
  out: number; in: number; buf: Buffer;
  peerId?: string;
  onFrame: (f: PeerFrame) => void;
  /** Frames that came in the same read as the first one, before the session was set up; establish() takes them. */
  early?: PeerFrame[];
}

/**
 * D80 point 4: an `address` frame from a peer whose key is `pinned`. The new address is taken only if it is a valid
 * "relay:<name>", the pairing already goes through the relay (or, with `learn`, has no address yet because this side was
 * the inviter of a pairing made through the relay: the frame then tells it where to dial back), the signature over peerAddressText(address, at) is the pinned
 * key's, and `at` is within the frame time window of `nowMs`. Returns the address to store, or undefined (ignored).
 */
export function acceptAddressFrame(pinned: Uint8Array, current: string, f: { address?: unknown; at?: unknown; sig?: unknown }, nowMs: number, learn = false): string | undefined {
  if (typeof f.address !== "string" || typeof f.at !== "number" || typeof f.sig !== "string") return undefined;
  if (!parseRelayAddress(f.address) || !(parseRelayAddress(current) || (learn && current === "")) || f.address === current) return undefined;
  if (Math.abs(f.at - nowMs) > PEER_LIMITS.clockSkewMs) return undefined;
  const sig = fromBase64Url(f.sig);
  if (!sig || sig.length !== 64) return undefined;
  try {
    const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pinned)]), format: "der", type: "spki" });
    return verify(null, Buffer.from(peerAddressText(f.address, f.at)), key, Buffer.from(sig)) ? f.address : undefined;
  } catch { return undefined; }
}

export interface PeerLink {
  listener(): { host: string; port: number } | null;
  createCode(label: string): Promise<PeerResult<PairingCodeCreated>>;
  cancelCode(id: string): Promise<boolean>;
  codeState(id: string): ReturnType<PeerStore["codeState"]>;
  accept(code: string): Promise<PeerResult<PeerRow>>;
  confirm(id: string, fingerprint: string): Promise<PeerResult<PeerRow>>;
  reject(id: string): Promise<PeerResult<PeerRow>>;
  cut(id: string): Promise<boolean>;
  view(p: PeerRow): Promise<PeerView>;
  connected(id: string): boolean;
  /**
   * D80: an upgrade on the public listener's PEER_RELAY_PATH, with its `orcie-peer-auth` value. Checked before any 101: false
   * means the caller answers exactly as for any unknown upgrade path, and nothing reached the peer code.
   */
  relayUpgrade(upgrade: unknown, auth: unknown, sock: Duplex, head: Buffer): boolean;
  /** Dials every paired instance that has an address and no open session (the timer does this every 30 s). */
  reconnectNow(): Promise<void>;
  /**
   * D80 point 4: this instance's cloud name changed. Tells every live peer the new address, signed with the identity key, and
   * resolves once the frames are written (at most 2 s), so the caller can then close the old tunnel.
   */
  announceAddress(address: string): Promise<void>;
  /**
   * The frame registry (C3, C4): one handler per frame type, for the application frames of an `active` pairing. A type must be
   * namespaced (`room.msg`, `agent.share`: lower case, with a dot) so it can never shadow a built-in frame, and a second handler
   * for a type throws. Frames of a type nobody registered are refused and audited, never passed through; a handler that throws
   * (or rejects) costs the peer a bare `rejected` frame, and the cause goes only to the local audit.
   */
  register(type: string, handler: PeerFrameHandler): void;
  /** Sends a registered-namespace frame to a connected, active pairing. False when it can't go (no session, not active, bad type). */
  sendFrame(peerId: string, type: string, body: Record<string, unknown>): boolean;
  /** Ends every open session (tests: a redial then has to go through again). */
  dropSessions(): void;
  /** Tests only (test login): the relay gate lets every well-formed header through, to drive the inner key pin. */
  openGateForTest(): void;
  stop(): Promise<void>;
}

export function createPeerLink(d: PeerLinkDeps): PeerLink {
  const now = () => d.clock.now();
  const audit = (kind: string, detail: string) => d.audit.record({ kind, detail }, now());
  const sessions = new Map<string, Conn>();
  const fps = new Map<string, string>();
  let server: tls.Server | undefined;
  let bound: { host: string; port: number } | undefined;
  let sync: Promise<void> = Promise.resolve();
  let stopped = false;
  const acceptTimes: number[] = []; // POST /api/peers/accept attempts, per instance (QA and lead on 118a777)
  const cutNoticeAt = new Map<string, number>(); // peer id -> last audit of a cut peer that came back
  const nonces = new Map<string, number>(); // D80: orcie-peer-auth nonces seen -> when they can be forgotten
  const pairFails = new Map<string, number>(); // D80: wrong first-contact HMACs per code id, from any address
  const relayNext = new Map<string, { at: number; wait: number }>(); // D80: redial backoff for peers behind the relay
  let gateOpenForTest = false;
  const relaySockets = new WeakSet<TLSSocket>(); // D80: sessions that run through the relay (either direction)
  const handlers = new Map<string, PeerFrameHandler>(); // C3, C4: the frame registry
  const badFrames = new WeakMap<Conn, number>();
  const queues = new WeakMap<Conn, { tail: Promise<void>; pending: number }>();
  const addressAcks = new Map<Conn, () => void>(); // D80 point 4: sessions told a new address, waiting for their address_ok

  const fingerprint = async (p: PeerRow) => {
    let f = fps.get(p.id);
    if (!f) { f = await pairingFingerprint(d.identity.publicKey, p.key); fps.set(p.id, f); }
    return f;
  };

  // ---- frames ----
  function send(c: Conn, f: Record<string, unknown>) {
    if (c.socket.destroyed) return;
    const body = Buffer.from(JSON.stringify({ ...f, seq: ++c.out, ts: now().getTime() }), "utf8");
    const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
    c.socket.write(Buffer.concat([head, body]));
  }
  function attach(socket: TLSSocket, onFrame: (f: PeerFrame) => void): Conn {
    const c: Conn = { socket, out: 0, in: 0, buf: Buffer.alloc(0), onFrame };
    socket.on("data", (chunk: Buffer) => {
      c.buf = Buffer.concat([c.buf, chunk]);
      while (c.buf.length >= 4) {
        const n = c.buf.readUInt32BE(0);
        if (n > PEER_LIMITS.frameMaxBytes) { socket.destroy(); return; }
        if (c.buf.length < 4 + n) break;
        const raw = c.buf.subarray(4, 4 + n); c.buf = c.buf.subarray(4 + n);
        let f: unknown;
        try { f = JSON.parse(raw.toString("utf8")); } catch { socket.destroy(); return; }
        const fr = f as { t?: unknown; seq?: unknown; ts?: unknown };
        // Strictly in order, and close to this server's clock: a replayed, reordered or delayed frame ends the connection.
        if (!fr || typeof fr !== "object" || typeof fr.t !== "string" || fr.seq !== c.in + 1 || typeof fr.ts !== "number"
          || Math.abs(fr.ts - now().getTime()) > PEER_LIMITS.clockSkewMs) {
          audit("peer.refused", `frame out of order or outside the time window${c.peerId ? ` from ${c.peerId}` : ""}`);
          socket.destroy(); return;
        }
        c.in++;
        try { c.onFrame(f as PeerFrame); } catch { socket.destroy(); return; }
      }
    });
    socket.on("error", () => undefined);
    return c;
  }
  /** The next frame, or undefined after `ms`; on that timeout the connection is closed unless `keepOnTimeout`. */
  const firstFrame = (c: Conn, ms: number = PEER_LIMITS.handshakeMs, keepOnTimeout = false) => new Promise<PeerFrame | undefined>((resolve) => {
    const t = setTimeout(() => { resolve(undefined); if (!keepOnTimeout) c.socket.destroy(); }, ms);
    c.onFrame = (f) => { clearTimeout(t); resolve(f); c.onFrame = (g) => { if ((c.early ??= []).length < 16) c.early.push(g); else c.socket.destroy(); }; };
    c.socket.once("close", () => { clearTimeout(t); resolve(undefined); });
  });

  // ---- an established session with a paired instance ----
  /** `first`: a frame the dialer already read while waiting for a refusal; it is handled before any that came after it. */
  function establish(c: Conn, p: PeerRow, first?: PeerFrame) {
    const old = sessions.get(p.id);
    if (old && old !== c) old.socket.destroy();
    c.peerId = p.id;
    sessions.set(p.id, c);
    d.store.update(p.id, { lastSeenAt: now().toISOString() });
    c.onFrame = (f) => onSessionFrame(c, f);
    c.socket.once("close", () => { if (sessions.get(p.id) === c) { sessions.delete(p.id); try { d.onSessionGone?.(p.id); } catch { /* nothing to hold */ } } });
    // [automapal-orcie-be-3] Until onSession has sent the queue again, a new room frame only queues, so it can't overtake older ones.
    try { d.onSessionGone?.(p.id); } catch { /* nothing to hold */ }
    const cur = d.store.peer(p.id);
    if (cur?.confirmedByMe && cur.state !== "cut") void fingerprint(cur).then((fp) => { if (!stopped) send(c, { t: "confirm", fingerprint: fp }); });
    // C4 test 9 [automapal-orcie-be-3]: the room frames queued while the pairing was offline go out now, after this tick's handshake frames.
    // D80 point 4: every new session through the relay starts with this instance's signed cloud address. A peer that was offline
    // during a rename (or whose rename the relay noticed before the peers were told) still holds the old name; the session this
    // side dials to it brings the new one, so no new pairing is needed. The same address is acknowledged and changes nothing.
    const mine = relaySockets.has(c.socket) ? d.relay?.name() : undefined;
    if (mine) { const address = `relay:${mine}`, at = now().getTime(); send(c, { t: "address", address, at, sig: toBase64Url(sign(null, Buffer.from(peerAddressText(address, at)), d.identity.keyPem)) }); }
    const early = [...(first ? [first] : []), ...(c.early ?? [])]; c.early = undefined;
    for (const f of early) { if (c.socket.destroyed) break; onSessionFrame(c, f); }
    if (d.onSession) setImmediate(() => { if (!stopped && sessions.get(p.id) === c) { try { d.onSession!(p.id); } catch { /* the queue stays; the next session tries again */ } } });
  }
  function onSessionFrame(c: Conn, f: PeerFrame) {
    const p = c.peerId ? d.store.peer(c.peerId) : undefined;
    if (!p || p.state === "cut") { c.socket.destroy(); return; }
    d.store.update(p.id, { lastSeenAt: now().toISOString() });
    if (f.t === "ping") { send(c, { t: "pong" }); return; }
    if (f.t === "address") {
      const next = f.address === p.address ? undefined : acceptAddressFrame(p.key, p.address, f, now().getTime(), relaySockets.has(c.socket));
      if (f.address === p.address) { /* the address it already has: nothing to change or refuse */ }
      else if (next) { d.store.update(p.id, { address: next }); relayNext.delete(p.id); audit("peer.address_changed", p.address ? `pairing ${p.id}: the other instance moved to ${next}` : `pairing ${p.id}: the other instance is reachable at ${next}`); }
      else audit("peer.refused", `pairing ${p.id}: an address message that was not signed by the pinned key, or not a cloud address`);
      send(c, { t: "address_ok" });
      return;
    }
    if (f.t === "address_ok") { addressAcks.get(c)?.(); addressAcks.delete(c); return; }
    if (f.t === "pong") return;
    if (f.t === "cut") {
      d.store.update(p.id, { state: "cut" }); d.onCut?.(p.id);
      audit("peer.cut", `the other instance cut pairing ${p.id}`);
      c.socket.destroy(); void syncListener(); return;
    }
    if (f.t === "confirm") {
      void fingerprint(p).then((mine) => {
        if (stopped) return; // the store may already be closed
        if (typeof f.fingerprint !== "string" || f.fingerprint !== mine) {
          // Each side saw a different fingerprint: a key was changed on the way. The pairing never becomes active.
          d.store.update(p.id, { confirmedByPeer: false });
          audit("peer.fingerprint_mismatch", `pairing ${p.id}: the other owner confirmed a different fingerprint`);
          return;
        }
        d.store.update(p.id, { confirmedByPeer: true });
        activate(p.id);
      });
      return;
    }
    if (f.t === "rejected") {
      // Exactly {t, seq, ts, of, reason}: a refusal carries no text, so an extra field is itself refused and audited.
      const extra = Object.keys(f).filter((k) => !["t", "seq", "ts", "of", "reason"].includes(k));
      if (extra.length > 0 || !FRAME_TYPE.test(String((f as { of?: unknown }).of)) && (f as { of?: unknown }).of !== "invalid") { audit("peer.refused", `pairing ${p.id}: a malformed "rejected" frame`); return; }
      audit("peer.rejected", `pairing ${p.id}: the other instance did not take a "${shown((f as { of?: unknown }).of, 40)}" frame`);
      return;
    }
    // The registry: only an active pairing carries application frames, and only a registered type reaches a handler.
    const type = (f as { t: string }).t;
    const handler = FRAME_TYPE.test(type) && type.length <= 40 ? handlers.get(type) : undefined;
    if (!handler || p.state !== "active") {
      const n = (badFrames.get(c) ?? 0) + 1; badFrames.set(c, n);
      audit("peer.refused", `pairing ${p.id}: ${handler ? "an application frame before the pairing is active" : `a frame of an unknown type "${shown(type, 40)}"`}`);
      send(c, { t: "rejected", of: FRAME_TYPE.test(type) && type.length <= 40 ? type : "invalid", reason: "unknown" });
      if (n >= MAX_BAD_FRAMES) c.socket.destroy();
      return;
    }
    const failed = (e: unknown) => {
      audit("peer.handler_error", `pairing ${p.id}: the handler for "${type}" failed: ${shown(e instanceof Error ? e.message : e, 200)}`);
      send(c, { t: "rejected", of: type, reason: "failed" });
      // A peer that keeps making handlers fail is cut off like one that sends unknown types, so it can't fill the audit log.
      const n = (badFrames.get(c) ?? 0) + 1; badFrames.set(c, n);
      if (n >= MAX_BAD_FRAMES) c.socket.destroy();
    };
    // One frame at a time per connection, in the order they arrived: the next handler starts when the previous one has settled.
    let q = queues.get(c);
    if (!q) { q = { tail: Promise.resolve(), pending: 0 }; queues.set(c, q); }
    if (q.pending >= MAX_QUEUED_FRAMES) { audit("peer.refused", `pairing ${p.id}: too many frames waiting behind a slow handler`); c.socket.destroy(); return; }
    q.pending++;
    const queue = q;
    queue.tail = queue.tail.then(async () => {
      // Read the pairing again: a frame that waited behind a slow handler must not run once the owner has cut it (the socket is destroyed only 500 ms after a cut).
      if (c.socket.destroyed || stopped || d.store.peer(p.id)?.state !== "active" || sessions.get(p.id) !== c) return;
      try { await handler({ peerId: p.id, frame: f as unknown as Record<string, unknown> }); } catch (e) { failed(e); }
    }).finally(() => { queue.pending--; });
  }
  function activate(id: string) {
    const p = d.store.peer(id);
    if (p && p.state === "pending_confirm" && p.confirmedByMe && p.confirmedByPeer) {
      d.store.update(id, { state: "active" });
      audit("peer.active", `pairing ${id} is active`);
    }
  }

  // ---- the listener side ----
  function onIncoming(socket: TLSSocket) {
    const key = keyOf(socket);
    if (!key) { socket.destroy(); return; }
    const c = attach(socket, () => undefined);
    void firstFrame(c).then((f) => {
      if (!f || stopped) return;
      if (f.t === "hello") {
        const p = d.store.byKey(key);
        if (!p) {
          const gone = d.store.anyByKey(key);
          if (gone?.state === "cut") {
            // Cut while it was away: tell it, so it marks the pairing cut and stops dialing; audit at most once an hour.
            send(c, { t: "refused", reason: "cut" });
            const last = cutNoticeAt.get(gone.id) ?? 0;
            if (now().getTime() - last > 3_600_000) { cutNoticeAt.set(gone.id, now().getTime()); audit("peer.refused", `pairing ${gone.id} was cut; the other instance was told`); }
          } else audit("peer.refused", "a connection with a key that is not paired");
          socket.end(); setTimeout(() => socket.destroy(), 500).unref(); return;
        }
        if (f.instanceId !== p.instanceId || f.instanceId !== instanceIdOf(key)) { audit("peer.refused", `pairing ${p.id}: the instance id does not match the pinned key`); socket.destroy(); return; }
        establish(c, p); return;
      }
      if (f.t === "bind") { void bind(c, key, f); return; }
      socket.destroy();
    });
  }
  async function bind(c: Conn, key: Buffer, f: Extract<PeerFrame, { t: "bind" }>) {
    const refuse = (reason: string) => { send(c, { t: "refused", reason }); c.socket.end(); setTimeout(() => c.socket.destroy(), 500).unref(); };
    const taken = typeof f.code === "string" ? d.store.takeCode(f.code, now()) : { ok: false as const, reason: "unknown" as const };
    if (!taken.ok) { audit("peer.refused", `a pairing attempt with a code that is ${taken.reason}`); refuse(taken.reason); void syncListener(); return; }
    const code = taken.code;
    const want = createHmac("sha256", code.secret).update(c.socket.exportKeyingMaterial(32, PEER_EXPORTER_LABEL, Buffer.alloc(0))).digest();
    const got = typeof f.proof === "string" ? fromBase64Url(f.proof) : undefined;
    if (!got || got.length !== want.length || !timingSafeEqual(Buffer.from(got), want)) {
      d.store.endCode(code.id, "spoiled", now());
      audit("peer.code_spoiled", `pairing code ${code.id}: a connection sent a wrong or missing proof; the code is used up`);
      refuse("spoiled"); void syncListener(); return;
    }
    if (typeof f.instanceId !== "string" || f.instanceId !== instanceIdOf(key) || typeof f.name !== "string") {
      d.store.endCode(code.id, "spoiled", now());
      audit("peer.code_spoiled", `pairing code ${code.id}: the other instance's id did not match its key`); refuse("spoiled"); void syncListener(); return;
    }
    if (d.store.byKey(key) || d.store.byInstance(f.instanceId)) { d.store.endCode(code.id, "spoiled", now()); audit("peer.refused", `pairing code ${code.id}: already paired with that instance`); refuse("already_paired"); void syncListener(); return; }
    const p: PeerRow = { id: `peer_${randomUUID().replace(/-/g, "").slice(0, 20)}`, instanceId: f.instanceId, name: cleanPeerName(f.name), key, address: "", state: "pending_confirm",
      confirmedByMe: false, confirmedByPeer: false, createdAt: now().toISOString() };
    d.store.addPeer(p);
    d.store.endCode(code.id, "accepted", now(), p.id);
    audit("peer.paired", `pairing ${p.id} created from code ${code.id}${code.label ? ` (${code.label})` : ""}; waiting for both owners to confirm`);
    send(c, { t: "bound", peerId: p.id });
    establish(c, p);
  }

  const pendingRaw = new Map<string, Socket>(); // accepted TCP connections whose TLS handshake hasn't finished
  async function openListener(): Promise<void> {
    if (server || !d.listen || stopped) return;
    if (!allowedExternalHost(d.listen.host)) throw new Error(`peer listener: refusing to bind ${d.listen.host}`);
    const s = tls.createServer({
      key: d.identity.keyPem, cert: d.identity.certPem, requestCert: true, rejectUnauthorized: false, ...TLS_COMMON,
      secureOptions: cryptoConstants.SSL_OP_NO_TICKET, sessionTimeout: 0,
      handshakeTimeout: PEER_LIMITS.handshakeMs,
    }, (socket) => {
      // The raw socket's handshake timeout ends once TLS is up: firstFrame bounds hello or bind after it, and an established
      // session must stay up while idle (before, every session this listener accepted died after handshakeMs without traffic).
      const k = `${socket.remoteAddress}|${socket.remotePort}`;
      pendingRaw.get(k)?.setTimeout(0); pendingRaw.delete(k);
      onIncoming(socket);
    });
    s.on("tlsClientError", () => undefined);
    // A connection that never finishes TLS (silent, or stuck mid-handshake) is dropped after handshakeMs.
    s.on("connection", (raw: Socket) => {
      const k = `${raw.remoteAddress}|${raw.remotePort}`;
      pendingRaw.set(k, raw);
      raw.setTimeout(PEER_LIMITS.handshakeMs, () => raw.destroy());
      raw.once("close", () => { if (pendingRaw.get(k) === raw) pendingRaw.delete(k); });
    });
    s.maxConnections = PEER_LIMITS.maxConnections;
    await new Promise<void>((ok, bad) => { s.once("error", bad); s.listen(d.listen!.port, d.listen!.host, ok); });
    const a = s.address();
    server = s; bound = { host: d.listen.host, port: typeof a === "object" && a ? a.port : d.listen.port };
  }
  async function closeListener() {
    const s = server; if (!s) return;
    server = undefined; bound = undefined;
    await new Promise<void>((ok) => s.close(() => ok()));
  }
  /** Open only while a code is pending or a pairing exists (D44). */
  const syncListener = (): Promise<void> => (sync = sync.then(async () => {
    const want = !!d.listen && !stopped && (d.store.liveCodes(now()) > 0 || d.store.peers().some((p) => p.state !== "cut"));
    if (want && !server) { try { await openListener(); } catch (e) { console.error("peer listener:", e instanceof Error ? e.message : "failed"); } }
    else if (!want && server) await closeListener();
  }).catch(() => undefined));

  // ---- D80: the gate in front of the peer code on the public listener ----
  const rawToKey = (raw: Uint8Array) => createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(raw)]), format: "der", type: "spki" });
  /** The gate's answer: false, or what passed (for a `key.` header, the instance the inner TLS must then prove to be). */
  function relayGate(h: unknown): false | { instanceId?: string } {
    const a = parsePeerRelayAuth(h);
    if (!a || stopped) return false;
    if (gateOpenForTest) return {};
    const t = now().getTime();
    if (Math.abs(a.ts - t) > PEER_RELAY_SKEW_MS) return false;
    for (const [n, until] of nonces) if (until <= t) nonces.delete(n);
    if (nonces.has(a.nonce) || nonces.size >= 10_000) return false;
    if (a.kind === "pair") {
      const code = d.store.codes(now()).find((c) => c.id === a.codeId);
      if (!code) return false;
      const want = createHmac("sha256", code.secret).update(peerPairText(a.codeId, a.ts, a.nonce, d.identity.instanceId)).digest();
      if (!timingSafeEqual(want, Buffer.from(a.mac))) {
        // Counted per code, whatever the address: a slow guess spread over many addresses still ends the code (lead's point 2).
        const n = (pairFails.get(a.codeId) ?? 0) + 1;
        pairFails.set(a.codeId, n);
        if (n >= PEER_RELAY_PAIR_FAILS) {
          pairFails.delete(a.codeId);
          if (d.store.takeCode(a.codeId, now()).ok) d.store.endCode(a.codeId, "spoiled", now());
          audit("peer.code_spoiled", `pairing code ${a.codeId}: ${n} first contacts through the relay had a wrong secret; the code is used up`);
          void syncListener();
        }
        return false;
      }
    } else {
      const p = d.store.byInstance(a.instanceId);
      if (!p || p.state === "cut") return false;
      let ok = false;
      try { ok = verify(null, Buffer.from(peerDialText(a.ts, a.nonce, d.identity.instanceId)), rawToKey(p.key), Buffer.from(a.sig)); } catch { ok = false; }
      if (!ok) return false;
    }
    nonces.set(a.nonce, t + PEER_RELAY_NONCE_KEEP_MS);
    return a.kind === "key" ? { instanceId: a.instanceId } : {};
  }
  function relayUpgrade(upgrade: unknown, auth: unknown, sock: Duplex, head: Buffer): boolean {
    if (String(upgrade ?? "").toLowerCase() !== PEER_RELAY_UPGRADE) return false;
    const passed = relayGate(auth);
    if (!passed) return false;
    // The relay passes a 101 only when the instance marks it as a session's; the mark is stripped there. No cookie is read or set.
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: ${PEER_RELAY_UPGRADE}\r\nconnection: Upgrade\r\norcie-auth: session\r\n\r\n`);
    if (head.length) sock.unshift(head);
    const t = new tls.TLSSocket(sock as Socket, {
      isServer: true, key: d.identity.keyPem, cert: d.identity.certPem, requestCert: true, rejectUnauthorized: false, ...TLS_COMMON,
    });
    const timer = setTimeout(() => t.destroy(), PEER_LIMITS.handshakeMs);
    t.on("error", () => undefined);
    t.once("close", () => { clearTimeout(timer); sock.destroy(); });
    // The HTTP server keeps an upgraded socket half-open: the other end finishing (the relay's END or RESET) would leave this
    // session looking connected until a ping failed. A peer stream has no half-close, so its end is the session's end.
    sock.once("end", () => t.destroy());
    t.once("end", () => t.destroy()); // the TLS layer takes over the socket's reads, and keeps its half-open setting
    relaySockets.add(t);
    t.once("secure", () => {
      clearTimeout(timer);
      // A `key.` header opens a stream only for the instance that signed it: the client certificate must hold that same key.
      const k = keyOf(t);
      if (passed.instanceId && (!k || instanceIdOf(k) !== passed.instanceId)) { audit("peer.refused", "a relay stream whose certificate is not the key that signed its header"); t.destroy(); return; }
      onIncoming(t);
    });
    return true;
  }
  const nonce = () => toBase64Url(randomBytes(16));
  const pairAuth = (codeId: string, secret: Uint8Array, target: string) => {
    const ts = now().getTime(), n = nonce();
    return `pair.${codeId}.${ts}.${n}.${toBase64Url(createHmac("sha256", Buffer.from(secret)).update(peerPairText(codeId, ts, n, target)).digest())}`;
  };
  const keyAuth = (target: string) => {
    const ts = now().getTime(), n = nonce();
    return `key.${d.identity.instanceId}.${ts}.${n}.${toBase64Url(sign(null, Buffer.from(peerDialText(ts, n, target)), d.identity.keyPem))}`;
  };

  // ---- the dialing side ----
  /** `auth` is the orcie-peer-auth value for a relay address (ignored for a direct one). */
  function dial(address: string, expectKey: Uint8Array, auth?: string): Promise<Conn | undefined> {
    const name = parseRelayAddress(address);
    const at = name ? undefined : parsePeerAddress(address);
    if (!name && !at) return Promise.resolve(undefined);
    if (name && (!d.relay || !auth)) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: Conn | undefined) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
      // The handshake must finish in time; an established session is never timed out for being quiet.
      const timer = setTimeout(() => { socket?.destroy(); finish(undefined); }, PEER_LIMITS.handshakeMs);
      let socket: TLSSocket | undefined;
      const go = (opts: tls.ConnectionOptions) => {
        const s = tls.connect({ ...opts, key: d.identity.keyPem, cert: d.identity.certPem, rejectUnauthorized: false, checkServerIdentity: () => undefined, ...TLS_COMMON }, () => {
          const k = keyOf(s);
          // The key, not the name: anything but the pinned key ends the connection before a frame is sent.
          if (!k || !timingSafeEqual(k, Buffer.from(expectKey))) { audit("peer.refused", `the instance at ${address} presented a key other than the pinned one`); s.destroy(); finish(undefined); return; }
          finish(attach(s, () => undefined));
        });
        socket = s;
        s.once("error", () => finish(undefined));
        s.once("close", () => finish(undefined));
      };
      if (at) { go({ host: at.host, port: at.port }); return; }
      void d.relay!.open(name!, auth!).then((raw) => {
        if (!raw) { finish(undefined); return; }
        if (done) { raw.destroy(); return; }
        go({ socket: raw });
        relaySockets.add(socket!);
        // The TLS layer over a stream doesn't end the stream: closing the session must close the relay stream too, or the other
        // side would keep a session that is gone.
        socket!.once("close", () => raw.destroy());
        raw.once("end", () => socket!.destroy());
        socket!.once("end", () => socket!.destroy());
      }, () => finish(undefined));
    });
  }
  async function reconnect(p: PeerRow) {
    const relayed = parseRelayAddress(p.address) !== undefined;
    const t = now().getTime(), next = relayNext.get(p.id);
    // Behind the relay an offline peer (Disconnected, or its tunnel down) is retried after 10 s, doubling to 10 minutes: the
    // pairing shows "offline", never a stream of errors.
    if (relayed && next && t < next.at) return;
    const c = await dial(p.address, p.key, relayed ? keyAuth(p.instanceId) : undefined);
    if (relayed) {
      const wait = c ? 0 : Math.min((next?.wait ?? 5_000) * 2, 600_000);
      if (c) relayNext.delete(p.id); else relayNext.set(p.id, { at: now().getTime() + wait, wait });
    }
    if (!c) return;
    const cur = d.store.peer(p.id);
    if (!cur || cur.state === "cut") { c.socket.destroy(); return; }
    // Silence here means accepted: a paired instance with nothing to say yet (a pairing neither side has confirmed) must keep
    // the session. (Before, the timeout closed it, so such a pairing could never reconnect.)
    const first = firstFrame(c, 1500, true);
    send(c, { t: "hello", instanceId: d.identity.instanceId });
    const f = await first; // either nothing yet (accepted; frames follow) or a refusal
    if (f?.t === "refused") {
      if (f.reason === "cut") { d.store.update(cur.id, { state: "cut" }); d.onCut?.(cur.id); audit("peer.cut", `the other instance had cut pairing ${cur.id}`); void syncListener(); }
      c.socket.destroy(); return;
    }
    if (c.socket.destroyed) return;
    establish(c, cur, f);
  }

  // C4 test 11 [automapal-orcie-be-3]: a pairing cut on the dialing side while no session was up. The listening side can't dial
  // back (it has no address for us), and we never dial a cut pairing, so it would keep the pairing, and our Orcie in its shared
  // rooms, for good. So we dial once to say "cut"; until that gets through, the notice stays pending (stored, so a restart
  // keeps it) and reconnectNow tries again.
  const telling = new Set<string>();
  async function tellCut(id: string) {
    const p = d.store.peer(id);
    if (!p || p.state !== "cut" || !p.cutNotice || !p.address || telling.has(id) || stopped) return;
    telling.add(id);
    try {
      const relayed = parseRelayAddress(p.address) !== undefined;
      const c = await dial(p.address, p.key, relayed ? keyAuth(p.instanceId) : undefined);
      if (!c) return; // unreachable: still pending
      // The listener takes "hello" as its first frame and only then reads session frames, so "cut" waits for its answer (or
      // for the silence that means it accepted). A "refused" means it has no live pairing with us: nothing left to tell.
      const first = firstFrame(c, 1500, true);
      send(c, { t: "hello", instanceId: d.identity.instanceId });
      const f = await first;
      if (c.socket.destroyed && !f) return; // closed before it answered: still pending
      if (f?.t !== "refused") send(c, { t: "cut" });
      c.socket.end(); setTimeout(() => c.socket.destroy(), 500).unref();
      if (!stopped) { d.store.update(id, { cutNotice: false }); audit("peer.cut", `the other instance was told that pairing ${id} was cut`); }
    } finally { telling.delete(id); }
  }

  const timers: NodeJS.Timeout[] = [];
  if (d.timers !== false) {
    const t1 = setInterval(() => { void link.reconnectNow(); for (const c of sessions.values()) send(c, { t: "ping" }); void syncListener(); }, 30_000);
    t1.unref(); timers.push(t1);
  }
  void syncListener();

  async function acceptOnce(raw: string): Promise<PeerResult<PeerRow>> {
    const b = decodePairingCode(raw); // also refuses an address outside the rules (public, link-local, 0.0.0.0, bad port)
    if (!b) return fail(400, "bad_code", "that is not a pairing code, or its address is neither a private-network address nor an Automapal cloud name");
    const at = parsePeerAddress(b.a), relayName = parseRelayAddress(b.a);
    // Loopback is a target too: only while our own listener is on loopback (dev and tests), never otherwise.
    if (at && isLoopbackHost(at.host) && !(d.listen && isLoopbackHost(d.listen.host))) return fail(400, "bad_code", "that code points at this machine's loopback address");
    if (relayName && !d.relay) return fail(400, "bad_code", "that code is for the Automapal cloud, which this instance doesn't use");
    if (relayName && relayName === d.relay?.name()) return fail(400, "bad_code", "that code is from this instance");
    if (Date.parse(b.e) <= now().getTime()) return fail(410, "code_expired", "the code has expired; ask for a new one");
    if (b.i === d.identity.instanceId) return fail(400, "bad_code", "that code is from this instance");
    const key = fromBase64Url(b.k)!, secret = fromBase64Url(b.s)!;
    if (instanceIdOf(key) !== b.i) return fail(400, "bad_code", "the code's instance id does not match its key");
    if (d.store.byKey(key) || d.store.byInstance(b.i)) return fail(409, "already_paired", "this instance is already paired with that one");
    const c = await dial(b.a, key, relayName ? pairAuth(b.c, secret, b.i) : undefined);
    if (!c) return fail(502, "peer_unreachable", "could not reach that instance with the key in the code");
    const proof = createHmac("sha256", Buffer.from(secret)).update(c.socket.exportKeyingMaterial(32, PEER_EXPORTER_LABEL, Buffer.alloc(0))).digest();
    const reply = firstFrame(c);
    send(c, { t: "bind", code: b.c, proof: toBase64Url(proof), instanceId: d.identity.instanceId, name: d.name });
    const f = await reply;
    if (!f || f.t !== "bound") {
      c.socket.destroy();
      const why = f?.t === "refused" ? f.reason : "unknown";
      audit("peer.refused", f ? `the instance at ${b.a} refused the pairing code (${why})`
        : `the instance at ${b.a} stopped answering after the key check (closed or timed out; are both clocks within 5 minutes?)`);
      if (why === "spoiled") return fail(410, "code_spoiled", "a failed pairing attempt used this code up; ask for a new one");
      if (why === "expired") return fail(410, "code_expired", "the code has expired; ask for a new one");
      if (why === "already_paired") return fail(409, "already_paired", "that instance is already paired with this one");
      // Reached, and its pinned key checked, but no answer: it closed, or said nothing within PEER_LIMITS.handshakeMs. The
      // usual cause is a clock more than PEER_LIMITS.clockSkewMs off, which ends the connection at the first frame (QA on #48).
      if (!f) return fail(502, "peer_closed", "the other instance stopped answering; check that both clocks are within 5 minutes");
      return fail(403, "peer_refused", "the other instance refused the code (used or cancelled)");
    }
    const p: PeerRow = { id: `peer_${randomUUID().replace(/-/g, "").slice(0, 20)}`, instanceId: b.i, name: cleanPeerName(b.n), key: Buffer.from(key), address: b.a, state: "pending_confirm",
      confirmedByMe: false, confirmedByPeer: false, createdAt: now().toISOString() };
    d.store.addPeer(p);
    audit("peer.paired", `pairing ${p.id} accepted; waiting for both owners to confirm`);
    establish(c, p);
    await syncListener();
    return { ok: true, value: d.store.peer(p.id)! };
  }

  const link: PeerLink = {
    listener: () => (bound ? { ...bound } : null),
    async createCode(label) {
      // D80: without a direct listener, a code points at this instance's cloud name, while its tunnel is up.
      const relayName = d.listen ? undefined : d.relay?.name();
      if (!d.listen && !relayName) return fail(409, "no_listener", "the peer listener is turned off on this instance, and it has no Automapal cloud name");
      if (d.store.codes(now()).length >= PEER_LIMITS.pendingCodesMax) return fail(429, "too_many", "too many codes are waiting; cancel one first");
      if (d.store.peers().filter((p) => p.state !== "cut").length >= PEER_LIMITS.peersMax) return fail(429, "too_many", "too many pairings");
      const id = `code_${randomUUID().replace(/-/g, "").slice(0, 16)}`, secret = randomBytes(32);
      const expiresAt = new Date(now().getTime() + PEER_LIMITS.codeTtlMs).toISOString();
      d.store.addCode({ id, label, secret, expiresAt });
      await syncListener();
      let address: string;
      if (relayName) address = `relay:${relayName}`;
      else {
        if (!bound) { d.store.cancelCode(id, now()); return fail(503, "no_listener", "the peer listener could not open"); }
        address = `${bound.host.includes(":") ? `[${bound.host}]` : bound.host}:${bound.port}`;
      }
      const code = encodePairingCode({ v: 1, c: id, i: d.identity.instanceId, n: d.name, k: toBase64Url(d.identity.publicKey), a: address, s: toBase64Url(secret), e: expiresAt });
      audit("peer.code_created", `pairing code ${id}${label ? ` (${label})` : ""}`);
      return { ok: true, value: { id, code, expiresAt } };
    },
    async cancelCode(id) {
      const ok = d.store.cancelCode(id, now());
      if (ok) { audit("peer.code_cancelled", `pairing code ${id}`); await syncListener(); }
      return ok;
    },
    async accept(raw) {
      const t = now().getTime();
      while (acceptTimes.length && acceptTimes[0]! <= t - 60_000) acceptTimes.shift();
      if (acceptTimes.length >= PEER_LIMITS.acceptsPerMinute) { audit("peer.accept_refused", "too many pairing attempts this minute"); return fail(429, "too_many", "too many pairing attempts; wait a minute"); }
      acceptTimes.push(t);
      const r = await acceptOnce(raw);
      audit("peer.accept", r.ok ? `paired as ${r.value.id}` : `refused: ${r.code}`);
      return r;
    },
    codeState: (id) => d.store.codeState(id, now()),
    async confirm(id, fp) {
      const p = d.store.peer(id);
      if (!p) return fail(404, "not_found", "no such pairing");
      if (p.state === "cut") return fail(409, "not_found", "that pairing was cut");
      if (fp !== await fingerprint(p)) return fail(409, "fingerprint_mismatch", "that is not the fingerprint this instance computed");
      if (!p.confirmedByMe) {
        d.store.update(id, { confirmedByMe: true });
        audit("peer.confirmed", `the owner confirmed the fingerprint of pairing ${id}`);
        const c = sessions.get(id); if (c) send(c, { t: "confirm", fingerprint: fp });
        activate(id);
      }
      return { ok: true, value: d.store.peer(id)! };
    },
    async reject(id) {
      const p = d.store.peer(id);
      if (!p) return fail(404, "not_found", "no such pairing");
      await link.cut(id);
      audit("peer.rejected", `the owner said the fingerprints of pairing ${id} differ`);
      return { ok: true, value: d.store.peer(id)! };
    },
    async cut(id) {
      const p = d.store.peer(id);
      if (!p) return false;
      if (p.state !== "cut") {
        d.store.update(id, { state: "cut" }); d.onCut?.(id);
        const c = sessions.get(id);
        if (c) { send(c, { t: "cut" }); c.socket.end(); setTimeout(() => c.socket.destroy(), 500).unref(); sessions.delete(id); }
        else if (p.address) d.store.update(id, { cutNotice: true }); // no session to say it on: tell it by dialing (tellCut)
        audit("peer.cut", `the owner cut pairing ${id}`);
        await syncListener();
        if (!c && p.address) void tellCut(id);
      }
      return true;
    },
    async view(p) {
      return { id: p.id, instanceId: p.instanceId, name: p.name, fingerprint: await fingerprint(p), state: p.state, confirmedByMe: p.confirmedByMe,
        confirmedByPeer: p.confirmedByPeer, connected: sessions.has(p.id) && p.state !== "cut", ...(p.lastSeenAt ? { lastSeenAt: p.lastSeenAt } : {}),
        via: parseRelayAddress(p.address) ? "tunnel" : "direct", address: p.address, createdAt: p.createdAt };
    },
    connected: (id) => sessions.has(id),
    relayUpgrade,
    async reconnectNow() {
      const all = d.store.peers();
      await Promise.all([
        ...all.filter((p) => p.state !== "cut" && p.address && !sessions.has(p.id)).map((p) => reconnect(p)),
        ...all.filter((p) => p.state === "cut" && p.cutNotice).map((p) => tellCut(p.id)),
      ]);
    },
    openGateForTest() { gateOpenForTest = true; },
    async announceAddress(address) {
      if (!parseRelayAddress(address)) return;
      const at = now().getTime();
      const sig = toBase64Url(sign(null, Buffer.from(peerAddressText(address, at)), d.identity.keyPem));
      await Promise.race([
        // Each peer answers address_ok once it has the frame; only then is the old tunnel safe to close.
        // Only sessions that run through the relay hear it: a direct (LAN) pairing doesn't change with the cloud name.
        Promise.all([...sessions.values()].filter((c) => relaySockets.has(c.socket)).map((c) => new Promise<void>((ok) => {
          if (c.socket.destroyed) return ok();
          addressAcks.set(c, ok);
          c.socket.once("close", () => { addressAcks.delete(c); ok(); });
          send(c, { t: "address", address, at, sig });
        }))),
        new Promise<void>((ok) => setTimeout(ok, 2000).unref()),
      ]);
      audit("peer.address_announced", `${[...sessions.values()].filter((c) => relaySockets.has(c.socket)).length} paired instance(s) told the new address ${address}`);
    },
    register(type, handler) {
      if (!FRAME_TYPE.test(type) || type.length > 40) throw new Error(`a peer frame type is namespaced, like "room.msg": ${shown(type, 40)}`);
      if (handlers.has(type)) throw new Error(`a handler for the peer frame "${type}" is already registered`);
      handlers.set(type, handler);
    },
    sendFrame(peerId, type, body) {
      const c = sessions.get(peerId);
      if (!c || c.socket.destroyed || !FRAME_TYPE.test(type) || type.length > 40 || d.store.peer(peerId)?.state !== "active") return false;
      const { t: _t, seq: _s, ts: _ts, ...rest } = body;
      send(c, { ...rest, t: type });
      return true;
    },
    dropSessions() { for (const c of sessions.values()) c.socket.destroy(); sessions.clear(); relayNext.clear(); },
    async stop() {
      stopped = true;
      for (const t of timers) clearInterval(t);
      for (const c of sessions.values()) c.socket.destroy();
      sessions.clear();
      await sync; await closeListener();
    },
  };
  return link;
}
