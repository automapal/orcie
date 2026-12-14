// D97(a): the one thing the relay reads of a visitor's TLS connection before it routes it: the ClientHello's server name (SNI).
// Nothing else is parsed, nothing is decrypted, and every byte read is passed on untouched. Author: automapal-backend-dev-2.

/** A ClientHello is at most this many bytes to be read (a TLS record is 16 KB at most). */
export const HELLO_MAX = 16 * 1024;

export type Hello = { kind: "need_more" } | { kind: "bad" } | { kind: "ok"; sni?: string };

/** The TLS fatal alert `unrecognized_name` (112): what a visitor for a name the relay won't carry is sent before the close. */
export const ALERT_UNRECOGNIZED_NAME = Buffer.from([0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x70]);

/**
 * Parses the start of a TLS connection. `need_more` until a whole first record is in; `bad` when it isn't a TLS ClientHello
 * (or is cut up or malformed in a way this parser won't follow: a ClientHello split over records is refused); `ok` with the
 * host name of the SNI extension, if there is exactly one host_name entry.
 */
export function parseClientHello(b: Buffer): Hello {
  if (b.length < 5) return { kind: "need_more" };
  if (b[0] !== 0x16 || b[1] !== 0x03 || b[2]! > 0x04) return { kind: "bad" };
  const recLen = b.readUInt16BE(3);
  if (recLen < 4 || recLen > HELLO_MAX) return { kind: "bad" };
  if (b.length < 5 + recLen) return { kind: "need_more" };
  const r = b.subarray(5, 5 + recLen);
  if (r[0] !== 0x01) return { kind: "bad" }; // a ClientHello
  const hsLen = (r[1]! << 16) | (r[2]! << 8) | r[3]!;
  if (hsLen + 4 > r.length) return { kind: "bad" }; // spread over more than one record
  let p = 4;
  const end = 4 + hsLen;
  const need = (n: number) => p + n <= end;
  if (!need(2 + 32 + 1)) return { kind: "bad" };
  p += 2 + 32;
  const sid = r[p]!; p += 1 + sid; if (!need(2)) return { kind: "bad" };
  const cs = r.readUInt16BE(p); p += 2 + cs; if (!need(1)) return { kind: "bad" };
  const cm = r[p]!; p += 1 + cm;
  if (p === end) return { kind: "ok" }; // no extensions: no SNI
  if (!need(2)) return { kind: "bad" };
  const extLen = r.readUInt16BE(p); p += 2;
  if (p + extLen > end) return { kind: "bad" };
  const extEnd = p + extLen;
  let sni: string | undefined; let seen = 0;
  while (p + 4 <= extEnd) {
    const type = r.readUInt16BE(p), len = r.readUInt16BE(p + 2); p += 4;
    if (p + len > extEnd) return { kind: "bad" };
    if (type === 0) {
      seen++;
      let q = p; const listEnd = p + len;
      if (len < 2 || r.readUInt16BE(q) !== len - 2) return { kind: "bad" };
      q += 2;
      while (q + 3 <= listEnd) {
        const nt = r[q]!, nl = r.readUInt16BE(q + 1); q += 3;
        if (q + nl > listEnd) return { kind: "bad" };
        if (nt === 0) { if (sni !== undefined) return { kind: "bad" }; sni = r.subarray(q, q + nl).toString("latin1"); }
        q += nl;
      }
    }
    p += len;
  }
  if (seen > 1) return { kind: "bad" };
  return sni === undefined ? { kind: "ok" } : { kind: "ok", sni };
}
