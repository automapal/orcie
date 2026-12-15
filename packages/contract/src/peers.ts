import { checkName } from "./names.js";
// Direct peer pairing between two full Orcie instances (C2, D44; docs/design/cloud-connect.md). Two owners pair once with a
// pairing code (text or QR), compare a fingerprint, and from then on the instances talk directly over LAN or Tailscale on a
// separate peer listener: Node's TLS 1.3, mutual authentication, each side pinning the other's Ed25519 key. The cloud (C0, C1)
// later carries the same protocol over its tunnel.

// ---------------------------------------------------------------------------------------------------------------------------
// Owner routes (owner only, CSRF, a session that passed 2FA; every write audited as peer.*, never with a code or secret).
//
// POST   /api/peers/codes {label?}        -> 201 PairingCodeCreated. Opens the peer listener while the code is pending.
// DELETE /api/peers/codes/:id             -> 204; 404 for a code already used, expired or cancelled.
// GET    /api/peers/codes/:id             -> CodeStateView, polled by the code panel; 404 an hour after the code ended.
// POST   /api/peers/accept {code}         -> 200 {peer: PeerView}: dials the code's address, proves the secret, pins the key.
//                                            Refusals: 400 bad_code (malformed, or an address outside the rules below),
//                                            410 code_expired, 410 code_spoiled (a failed attempt used it up), 409 already_paired,
//                                            403 peer_refused (used, cancelled or refused), 502 peer_closed (reached and verified,
//                                            then it stopped answering, closed or timed out: most often clocks more than PEER_LIMITS.clockSkewMs
//                                            apart), 502 peer_unreachable (refused, timed
//                                            out or failed TLS: one answer for all, so accept is no port scanner), 429 too_many
//                                            (PEER_LIMITS.acceptsPerMinute per instance: another sign-in does not reset it).
//                                            Every attempt is audited. The dialed address must be an IP literal on a private
//                                            network or Tailscale (allowedPeerHost); loopback only while this instance's own peer
//                                            listener is on loopback; ports 1 to 65535.
// POST   /api/peers/:id/confirm {fingerprint} -> 200 {peer}. The owner says the fingerprints match; `fingerprint` must equal the
//                                            one this side computed (409 fingerprint_mismatch otherwise). The pairing becomes
//                                            `active` only when both sides confirmed the same fingerprint.
// POST   /api/peers/:id/reject {}         -> 200 {peer} with state "cut": the owner says the fingerprints differ.
// DELETE /api/peers/:id                   -> 204. Cuts the pairing: the live session ends at once, the peer is told if
//                                            reachable, and anything it sends afterwards is refused.
// GET    /api/peers                       -> PeersView. Cut pairings are left out (the cut stays in the audit log).
// GET    /api/peers/listener              -> PeerListenerView.
// ---------------------------------------------------------------------------------------------------------------------------

export const PEER_LIMITS = {
  codeTtlMs: 10 * 60_000,
  /** A frame's timestamp may differ from this server's clock (the test clock, in tests) by at most this much. */
  clockSkewMs: 5 * 60_000,
  labelMax: 60,
  nameMax: 60,
  frameMaxBytes: 1024 * 1024,
  pendingCodesMax: 5,
  peersMax: 50,
  /** POST /api/peers/accept attempts per minute, per instance. */
  acceptsPerMinute: 10,
  /** A dial must finish the TLS handshake within this; a connection must send its first frame within this. */
  handshakeMs: 5_000,
  /** Open connections on the peer listener. */
  maxConnections: 32,
  /** How long an ended code's state can still be read. */
  codeStateKeepMs: 60 * 60_000,
} as const;

/** GET /api/peers/codes/:id. `spoiled`: a failed attempt (wrong or missing proof) used it up; `peerId` once `accepted`. */
export interface CodeStateView { readonly state: "waiting" | "accepted" | "expired" | "cancelled" | "spoiled"; readonly expiresAt: string; readonly peerId?: string }

/** The pairing's lifecycle. `connected` and `lastSeenAt` say whether the peer is reachable right now. */
export type PeerState = "pending_confirm" | "active" | "cut";

export interface PeerView {
  readonly id: string;
  /** The other instance's id: hex of the first 16 bytes of SHA-256 over its Ed25519 public key. */
  readonly instanceId: string;
  /** The name the other owner gave their instance; plain text, at most PEER_LIMITS.nameMax. */
  readonly name: string;
  /** pairingFingerprint over both instances' keys, as the server computed it. The page only shows it. */
  readonly fingerprint: string;
  readonly state: PeerState;
  readonly confirmedByMe: boolean;
  readonly confirmedByPeer: boolean;
  /** A TLS session with the peer is open now. */
  readonly connected: boolean;
  readonly lastSeenAt?: string;
  readonly via: "direct" | "tunnel";
  /** host:port this side dials, or "" when only the peer dials in. */
  readonly address: string;
  readonly createdAt: string;
}

export interface PendingCodeView { readonly id: string; readonly label: string; readonly expiresAt: string }
export interface PeersView { readonly nameDomain?: string; readonly peers: readonly PeerView[]; readonly codes: readonly PendingCodeView[] }
export interface PeerListenerView { readonly listener: { readonly host: string; readonly port: number } | null }

/** 201 from POST /api/peers/codes. `code` is a secret that works once: show it once, never store it, mask it in screenshots. */
export interface PairingCodeCreated { readonly id: string; readonly code: string; readonly expiresAt: string }
export type PeerRefusal = "bad_body" | "bad_code" | "code_expired" | "code_spoiled" | "peer_unreachable" | "already_paired" | "peer_refused" | "peer_closed" | "fingerprint_mismatch" | "too_many" | "not_found" | "no_listener";

// ---------------------------------------------------------------------------------------------------------------------------
// The pairing code: "orcie-pair:1:" + base64url(JSON PairingCodeBody). It fits a QR code (about 300 characters).
// ---------------------------------------------------------------------------------------------------------------------------
export const PAIRING_CODE_PREFIX = "orcie-pair:1:";
export interface PairingCodeBody {
  readonly v: 1;
  /** The code's id on the creating side. */
  readonly c: string;
  /** The creating instance's id and name. */
  readonly i: string;
  readonly n: string;
  /** Its Ed25519 public key, raw 32 bytes, base64url. */
  readonly k: string;
  /** The address to dial: an IP literal and port, "100.64.0.7:7792" or "[fd7a::1]:7792"; or "relay:<cloud name>" (D80). */
  readonly a: string;
  /** One-time secret, 32 random bytes, base64url. */
  readonly s: string;
  /** Expiry, ISO 8601. */
  readonly e: string;
}

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string): Uint8Array | undefined => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return undefined;
  try { return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)); } catch { return undefined; }
};
export const toBase64Url = b64u;
export const fromBase64Url = unb64u;

/**
 * The peer address rules (D44, same as the external listener): an IP literal on loopback, a private network (10/8, 172.16/12,
 * 192.168/16), Tailscale (100.64/10) or IPv6 unique-local (fc00::/7) or ::1. Never 0.0.0.0, ::, link-local or public.
 */
export function allowedPeerHost(h: string): boolean {
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (v4.slice(1).some((x) => Number(x) > 255 || (x.length > 1 && x.startsWith("0")))) return false;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (!/^[0-9a-fA-F:]+$/.test(h) || !h.includes(":") || (h.match(/::/g) ?? []).length > 1) return false;
  const x = h.toLowerCase();
  return x === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(x);
}
export const isLoopbackHost = (h: string) => h === "::1" || /^127\./.test(h);
/** "host:port" or "[v6]:port" with an allowed host and a port from 1 to 65535; undefined otherwise. */
export function parsePeerAddress(a: string): { host: string; port: number } | undefined {
  const m = a.match(/^(?:\[([0-9a-fA-F:]+)\]|(\d{1,3}(?:\.\d{1,3}){3})):(\d{1,5})$/);
  if (!m) return undefined;
  const host = m[1] ?? m[2]!, port = Number(m[3]);
  return allowedPeerHost(host) && port >= 1 && port <= 65535 ? { host, port } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------
// D80: C2 over the relay. The peer's mutual TLS runs inside an upgraded stream on the existing name host; before the 101 the
// instance checks one header, `orcie-peer-auth`, in one of two forms (a fresh 128-bit nonce in each, used once):
//   first contact:  pair.<code id>.<ts>.<nonce>.<HMAC-SHA256(secret, peerPairText(...))>
//   after pairing:  key.<instance id>.<ts>.<nonce>.<Ed25519 signature over peerDialText(...)>
// ---------------------------------------------------------------------------------------------------------------------------
export const PEER_RELAY_PATH = "/.orcie/peer";
export const PEER_RELAY_UPGRADE = "orcie-peer";
export const PEER_RELAY_AUTH_HEADER = "orcie-peer-auth";
/** How far a header's time may be from ours, and how long a nonce is remembered (longer than the window, as Disconnect's). */
export const PEER_RELAY_SKEW_MS = 5 * 60_000;
export const PEER_RELAY_NONCE_KEEP_MS = 660_000;
/** Wrong first-contact HMACs for one code, from any address, before the code is dead (D80, the lead's point 2). */
export const PEER_RELAY_PAIR_FAILS = 5;

/** "relay:<name>" with a valid cloud name, or undefined. */
export function parseRelayAddress(a: string): string | undefined {
  const m = /^relay:([a-z0-9-]{3,32})$/.exec(a);
  return m && checkName(m[1]) === "ok" ? m[1] : undefined;
}
export const isPeerAddress = (a: string): boolean => parsePeerAddress(a) !== undefined || parseRelayAddress(a) !== undefined;
export const peerPairText = (codeId: string, ts: number, nonce: string, target: string) => `orcie-peer-pair|${codeId}|${ts}|${nonce}|${target}`;
export const peerAddressText = (address: string, at: number) => `orcie-peer-address|${address}|${at}`;
export const peerDialText = (ts: number, nonce: string, target: string) => `orcie-peer-dial|${ts}|${nonce}|${target}`;

export type PeerRelayAuth =
  | { readonly kind: "pair"; readonly codeId: string; readonly ts: number; readonly nonce: string; readonly mac: Uint8Array }
  | { readonly kind: "key"; readonly instanceId: string; readonly ts: number; readonly nonce: string; readonly sig: Uint8Array };
/** Parses the header's shape only (the caller checks time, nonce reuse and the MAC or signature). */
export function parsePeerRelayAuth(h: unknown): PeerRelayAuth | undefined {
  if (typeof h !== "string" || h.length > 300) return undefined;
  const p = h.split(".");
  if (p.length !== 5 || !/^[0-9]{1,15}$/.test(p[2]!) || !/^[A-Za-z0-9_-]{22}$/.test(p[3]!)) return undefined;
  const ts = Number(p[2]), nonce = p[3]!, last = unb64u(p[4]!);
  if (unb64u(nonce)?.length !== 16 || !last) return undefined;
  if (p[0] === "pair" && /^[A-Za-z0-9_-]{8,64}$/.test(p[1]!) && last.length === 32) return { kind: "pair", codeId: p[1]!, ts, nonce, mac: last };
  if (p[0] === "key" && /^[0-9a-f]{32}$/.test(p[1]!) && last.length === 64) return { kind: "key", instanceId: p[1]!, ts, nonce, sig: last };
  return undefined;
}

export function encodePairingCode(body: PairingCodeBody): string {
  return PAIRING_CODE_PREFIX + b64u(new TextEncoder().encode(JSON.stringify(body)));
}

/** Parses and checks a pasted or scanned code. Undefined for anything malformed; expiry is the caller's check. */
export function decodePairingCode(raw: string): PairingCodeBody | undefined {
  const s = raw.trim();
  if (!s.startsWith(PAIRING_CODE_PREFIX) || s.length > 2000) return undefined;
  const bytes = unb64u(s.slice(PAIRING_CODE_PREFIX.length));
  if (!bytes) return undefined;
  let o: unknown;
  try { o = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return undefined; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const b = o as Record<string, unknown>;
  const keys = ["v", "c", "i", "n", "k", "a", "s", "e"];
  if (Object.keys(b).length !== keys.length || !keys.every((k) => k in b)) return undefined;
  if (b["v"] !== 1) return undefined;
  for (const k of keys.slice(1)) if (typeof b[k] !== "string") return undefined;
  const str = (k: string) => b[k] as string;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(str("c")) || !/^[0-9a-f]{32}$/.test(str("i"))) return undefined;
  if (str("n").length < 1 || str("n").length > PEER_LIMITS.nameMax) return undefined;
  if (unb64u(str("k"))?.length !== 32 || unb64u(str("s"))?.length !== 32) return undefined;
  if (!isPeerAddress(str("a"))) return undefined;
  if (Number.isNaN(Date.parse(str("e")))) return undefined;
  return b as unknown as PairingCodeBody;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The fingerprint both owners compare: SHA-256 over "orcie-pair-v1" and both raw Ed25519 public keys in byte order, first 96
// bits as six groups of four hex characters. Covers both keys, so a key swapped on either side changes it. The server computes
// it; the page only shows it (WebCrypto is missing on plain-http LAN origins).
// ---------------------------------------------------------------------------------------------------------------------------
export const FINGERPRINT_LABEL = "orcie-pair-v1";
/** An instance's id: hex of the first 16 bytes of SHA-256 over its raw 32-byte Ed25519 public key. */
export async function instanceIdFor(key: Uint8Array): Promise<string> {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", Uint8Array.from(key)));
  return [...d.slice(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export async function pairingFingerprint(keyA: Uint8Array, keyB: Uint8Array): Promise<string> {
  const cmp = (x: Uint8Array, y: Uint8Array) => { for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return x.length - y.length; };
  const [a, b] = cmp(keyA, keyB) <= 0 ? [keyA, keyB] : [keyB, keyA];
  const label = new TextEncoder().encode(FINGERPRINT_LABEL);
  const buf = new Uint8Array(label.length + a.length + b.length);
  buf.set(label, 0); buf.set(a, label.length); buf.set(b, label.length + a.length);
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", buf));
  const hex = [...d.slice(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{4}/g)!.join(" ");
}

// ---------------------------------------------------------------------------------------------------------------------------
// The wire (peer listener, ORCIE_PEER_HOST and ORCIE_PEER_PORT; default 127.0.0.1:7792, e2e 7793).
// TLS 1.3 only, both sides present a self-signed certificate for their Ed25519 key, no certificate authority, no session
// tickets or resumption; each side compares the certificate's whole public key with the one it pinned, before any frame.
// Frames: a 4-byte big-endian length, then UTF-8 JSON, at most PEER_LIMITS.frameMaxBytes. Every frame carries `seq` (1, 2, 3...
// per direction per connection, strictly increasing) and `ts` (milliseconds since 1970); a frame out of order or outside
// PEER_LIMITS.clockSkewMs closes the connection.
// ---------------------------------------------------------------------------------------------------------------------------
export const PEER_EXPORTER_LABEL = "orcie-pair-v1";
export type PeerFrame =
  /** First frame from the accepting side on a pairing connection. `code` is the code id `c`, never the whole code (the secret
   * never crosses the wire); proof = HMAC-SHA256(secret, exportKeyingMaterial(label, 32, empty context)), base64url. Wrong,
   * missing or relayed: a `refused` frame, the connection closes and the code is spoiled. */
  | { readonly t: "bind"; readonly seq: number; readonly ts: number; readonly code: string; readonly proof: string; readonly instanceId: string; readonly name: string }
  | { readonly t: "bound"; readonly seq: number; readonly ts: number; readonly peerId: string }
  /** The listener will not take this bind or hello; sent before it closes. For a hello from a key it has cut: "cut", and the
   * other side marks the pairing cut and stops dialing. */
  | { readonly t: "refused"; readonly seq: number; readonly ts: number; readonly reason: "spoiled" | "used" | "expired" | "cancelled" | "unknown" | "already_paired" | "cut" }
  /** First frame on a later connection between paired instances (the pinned keys already authenticate it); `instanceId` must
   * equal instanceIdFor(the client certificate's key). */
  | { readonly t: "hello"; readonly seq: number; readonly ts: number; readonly instanceId: string }
  /** The sender's owner confirmed; `fingerprint` is what the sender computed. A different one keeps the pairing from activating. */
  | { readonly t: "confirm"; readonly seq: number; readonly ts: number; readonly fingerprint: string }
  | { readonly t: "cut"; readonly seq: number; readonly ts: number }
  /** D80: the sender's cloud name changed; sent to live peers before its old tunnel closes. `sig` is the sender's Ed25519
   * signature (base64url) over peerAddressText(address, at); the receiver checks it against the pinned key. */
  | { readonly t: "address"; readonly seq: number; readonly ts: number; readonly address: string; readonly at: number; readonly sig: string }
  /** The answer to `address` (whether or not it was taken), so the sender knows the frame arrived before its tunnel closes. */
  | { readonly t: "address_ok"; readonly seq: number; readonly ts: number }
  /** The answer to a frame that was not taken, never carrying text from the failure: `of` is the type it answers (at most 40
   * characters of [a-z0-9._-]); `unknown`: no handler for that type; `failed`: its handler failed (the cause stays in the local audit). */
  | { readonly t: "rejected"; readonly seq: number; readonly ts: number; readonly of: string; readonly reason: "unknown" | "failed" }
  | { readonly t: "ping"; readonly seq: number; readonly ts: number }
  | { readonly t: "pong"; readonly seq: number; readonly ts: number };
