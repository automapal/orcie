// Direct peer pairing between two full Orcie instances (C2, D44; docs/design/cloud-connect.md). Two owners pair once with a
// pairing code (text or QR), compare a fingerprint, and from then on the instances talk directly over LAN or Tailscale on a
// separate peer listener: Node's TLS 1.3, mutual authentication, each side pinning the other's Ed25519 key. The cloud (C0, C1)
// later carries the same protocol over its tunnel.

// ---------------------------------------------------------------------------------------------------------------------------
// Owner routes (owner only, CSRF, a session that passed 2FA; every write audited as peer.*, never with a code or secret).
//
// POST   /api/peers/codes {label?}        -> 201 PairingCodeCreated. Opens the peer listener while the code is pending.
// DELETE /api/peers/codes/:id             -> 204; 404 for a code already used, expired or cancelled.
// POST   /api/peers/accept {code}         -> 200 {peer: PeerView}: dials the code's address, proves the secret, pins the key.
//                                            Refusals: 400 bad_code, 410 code_expired, 502 peer_unreachable, 409 already_paired,
//                                            403 peer_refused (wrong key, proof refused, or the code was used up).
// POST   /api/peers/:id/confirm {fingerprint} -> 200 {peer}. The owner says the fingerprints match; `fingerprint` must equal the
//                                            one this side computed (409 fingerprint_mismatch otherwise). The pairing becomes
//                                            `active` only when both sides confirmed the same fingerprint.
// POST   /api/peers/:id/reject {}         -> 200 {peer} with state "cut": the owner says the fingerprints differ.
// DELETE /api/peers/:id                   -> 204. Cuts the pairing: the live session ends at once, the peer is told if
//                                            reachable, and anything it sends afterwards is refused.
// GET    /api/peers                       -> PeersView.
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
} as const;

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
export interface PeersView { readonly peers: readonly PeerView[]; readonly codes: readonly PendingCodeView[] }
export interface PeerListenerView { readonly listener: { readonly host: string; readonly port: number } | null }

/** 201 from POST /api/peers/codes. `code` is a secret that works once: show it once, never store it, mask it in screenshots. */
export interface PairingCodeCreated { readonly id: string; readonly code: string; readonly expiresAt: string }
export type PeerRefusal = "bad_body" | "bad_code" | "code_expired" | "peer_unreachable" | "already_paired" | "peer_refused" | "fingerprint_mismatch" | "too_many" | "not_found" | "no_listener";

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
  /** The address to dial: an IP literal and port, "100.64.0.7:7792" or "[fd7a::1]:7792". */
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
  if (!/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}$/.test(str("a"))) return undefined;
  if (Number.isNaN(Date.parse(str("e")))) return undefined;
  return b as unknown as PairingCodeBody;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The fingerprint both owners compare: SHA-256 over "orcie-pair-v1" and both raw Ed25519 public keys in byte order, first 96
// bits as six groups of four hex characters. Covers both keys, so a key swapped on either side changes it. The server computes
// it; the page only shows it (WebCrypto is missing on plain-http LAN origins).
// ---------------------------------------------------------------------------------------------------------------------------
export const FINGERPRINT_LABEL = "orcie-pair-v1";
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
  /** First frame from the accepting side on a pairing connection: proof = HMAC-SHA256(secret, exportKeyingMaterial(label, 32)),
   * base64url. Wrong, missing or relayed: the connection closes and the code is used up. */
  | { readonly t: "bind"; readonly seq: number; readonly ts: number; readonly code: string; readonly proof: string; readonly instanceId: string; readonly name: string }
  | { readonly t: "bound"; readonly seq: number; readonly ts: number; readonly peerId: string }
  /** First frame on a later connection between paired instances (the pinned keys already authenticate it). */
  | { readonly t: "hello"; readonly seq: number; readonly ts: number; readonly instanceId: string }
  /** The sender's owner confirmed; `fingerprint` is what the sender computed. A different one keeps the pairing from activating. */
  | { readonly t: "confirm"; readonly seq: number; readonly ts: number; readonly fingerprint: string }
  | { readonly t: "cut"; readonly seq: number; readonly ts: number }
  | { readonly t: "ping"; readonly seq: number; readonly ts: number }
  | { readonly t: "pong"; readonly seq: number; readonly ts: number };
