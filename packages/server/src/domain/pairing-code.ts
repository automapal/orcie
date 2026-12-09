// D98: the 6-digit check code and the commit of the invite-by-name pairing. Both Orcies compute these themselves; the cloud never sees or
// sends the code. Fields are length-prefixed (4 bytes, big endian), so no two different inputs give the same bytes.
// A is the sender of the invite, B the receiver. Keys are raw 32-byte Ed25519 public keys, nonces are 16 random bytes.
import { createHash } from "node:crypto";

export const PAIR_CODE_LABEL = "orcie-pair-code-v1";
export const PAIR_COMMIT_LABEL = "orcie-pair-commit-v1";

function frame(parts: (string | Uint8Array)[]): Buffer {
  const out: Buffer[] = [];
  for (const p of parts) {
    const b = typeof p === "string" ? Buffer.from(p, "utf8") : Buffer.from(p);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length);
    out.push(len, b);
  }
  return Buffer.concat(out);
}

/** A's commitment, sent first: a hash of A's key and A's random value, so A cannot pick its key after seeing B's. */
export function pairCommit(keyA: Uint8Array, nonceA: Uint8Array): string {
  return createHash("sha256").update(frame([PAIR_COMMIT_LABEL, keyA, nonceA])).digest("base64url");
}

/** B checks A's reveal against the commitment it received first. */
export function checkReveal(commit: string, keyA: Uint8Array, nonceA: Uint8Array): boolean {
  return pairCommit(keyA, nonceA) === commit;
}

export interface PairTranscript {
  nameA: string;
  nameB: string;
  keyA: Uint8Array;
  keyB: Uint8Array;
  nonceA: Uint8Array;
  nonceB: Uint8Array;
}

/** SHA-256 over the label, both names, both keys and both random values, in this fixed order. Both sides sign this. */
export function pairTranscriptHash(t: PairTranscript): Buffer {
  return createHash("sha256").update(frame([PAIR_CODE_LABEL, t.nameA, t.nameB, t.keyA, t.keyB, t.nonceA, t.nonceB])).digest();
}

/** First 4 bytes of the transcript hash as a big-endian integer, mod 1,000,000, zero-padded to 6 digits. */
export function pairCode(t: PairTranscript): string {
  const n = pairTranscriptHash(t).readUInt32BE(0) % 1_000_000;
  return String(n).padStart(6, "0");
}

/** "123 456" for display. */
export function formatPairCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}
