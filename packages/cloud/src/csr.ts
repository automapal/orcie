// D97(a) slice 3: the cloud's checks on an instance's certificate request. The instance makes its own key and sends a PKCS#10 request;
// the cloud asks Let's Encrypt for exactly that name and never sees the key. Node has no request parser, so the small piece of DER this
// needs is read here. Author: automapal-backend-dev-2.
import { createPublicKey, verify, type KeyObject } from "node:crypto";

export type CsrCheck = { ok: true; publicKey: KeyObject; spkiDer: Buffer } | { ok: false; why: "malformed" | "weak_key" | "bad_signature" | "bad_names" | "unsupported_algorithm" };

interface Tlv { tag: number; start: number; end: number; hdr: number }
/** One DER element at `pos`: its tag and where its body is. Throws on anything off (long forms over 3 bytes, indefinite length, overrun). */
function tlv(b: Buffer, pos: number, limit = b.length): Tlv {
  if (pos + 2 > limit) throw new Error("short");
  const tag = b[pos]!; let len = b[pos + 1]!; let hdr = 2;
  if ((tag & 0x1f) === 0x1f) throw new Error("high tag");
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 3 || pos + 2 + n > limit) throw new Error("length");
    len = 0; for (let i = 0; i < n; i++) len = len * 256 + b[pos + 2 + i]!;
    hdr = 2 + n;
  }
  const start = pos + hdr, end = start + len;
  if (end > limit) throw new Error("overrun");
  return { tag, start, end, hdr };
}
/** The children of a constructed element. */
function kids(b: Buffer, t: Tlv): Tlv[] {
  const out: Tlv[] = []; let p = t.start;
  while (p < t.end) { const k = tlv(b, p, t.end); out.push(k); p = k.end; }
  return out;
}
const oid = (b: Buffer, t: Tlv): string => {
  if (t.tag !== 0x06 || t.end <= t.start) throw new Error("oid");
  const out: number[] = []; let v = 0;
  for (let i = t.start; i < t.end; i++) { v = v * 128 + (b[i]! & 0x7f); if (!(b[i]! & 0x80)) { out.push(v); v = 0; } }
  const first = out[0]!; return [Math.min(2, Math.floor(first / 40)), first - 40 * Math.min(2, Math.floor(first / 40)), ...out.slice(1)].join(".");
};
const OID_EXT_REQUEST = "1.2.840.113549.1.9.14", OID_SAN = "2.5.29.17";
const SIG: Record<string, string> = { "1.2.840.10045.4.3.2": "sha256", "1.2.840.10045.4.3.3": "sha384", "1.2.840.113549.1.1.11": "sha256", "1.2.840.113549.1.1.12": "sha384" };

const pemToDer = (s: string): Buffer | undefined => {
  const m = /^-----BEGIN (?:NEW )?CERTIFICATE REQUEST-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END (?:NEW )?CERTIFICATE REQUEST-----\s*$/.exec(s.trim());
  return m ? Buffer.from(m[1]!.replace(/\s+/g, ""), "base64") : undefined;
};

/** A request is acceptable when it is well formed and signed by its own key, the key is P-256 or RSA of 2048 bits or more, and its only
 *  name is `name`: one subjectAltName extension holding one dNSName equal to it, no other names and no other extensions. */
export function checkCsr(pem: string, name: string): CsrCheck {
  const bad = (why: Exclude<CsrCheck, { ok: true }>["why"]): CsrCheck => ({ ok: false, why });
  const der = pemToDer(pem);
  if (!der || der.length > 8192) return bad("malformed");
  try {
    const top = tlv(der, 0);
    if (top.tag !== 0x30 || top.end !== der.length) return bad("malformed");
    const [info, alg, sig] = kids(der, top);
    if (!info || !alg || !sig || info.tag !== 0x30 || alg.tag !== 0x30 || sig.tag !== 0x03) return bad("malformed");
    const algOid = oid(der, kids(der, alg)[0]!);
    const hash = SIG[algOid];
    if (!hash) return bad("unsupported_algorithm");
    const [ver, , spki, attrs] = kids(der, info);
    if (!ver || !spki || spki.tag !== 0x30 || ver.tag !== 0x02) return bad("malformed");
    const spkiDer = der.subarray(spki.start - spki.hdr, spki.end);
    let publicKey: KeyObject;
    try { publicKey = createPublicKey({ key: spkiDer, format: "der", type: "spki" }); } catch { return bad("malformed"); }
    const kt = publicKey.asymmetricKeyType, d = publicKey.asymmetricKeyDetails;
    const strong = (kt === "ec" && d?.namedCurve === "prime256v1") || (kt === "rsa" && (d?.modulusLength ?? 0) >= 2048);
    if (!strong) return bad("weak_key");
    if ((kt === "ec") !== algOid.startsWith("1.2.840.10045")) return bad("unsupported_algorithm"); // the algorithm must belong to the key's kind
    // The signature (a BIT STRING with no unused bits) over the request info.
    if (der[sig.start] !== 0) return bad("malformed");
    const ok = verify(hash, der.subarray(info.start - info.hdr, info.end), publicKey, der.subarray(sig.start + 1, sig.end));
    if (!ok) return bad("bad_signature");
    // Names: the extensionRequest attribute, [0] in the request info, holds the extensions.
    if (!attrs || attrs.tag !== 0xa0) return bad("bad_names");
    let names: string[] | undefined; let extCount = 0;
    for (const a of kids(der, attrs)) {
      const [aOid, aSet] = kids(der, a);
      if (!aOid || !aSet || oid(der, aOid) !== OID_EXT_REQUEST) continue; // other attributes (a challenge password) change nothing the cloud signs
      for (const exts of kids(der, aSet)) for (const e of kids(der, exts)) {
        extCount++;
        const parts = kids(der, e);
        if (oid(der, parts[0]!) !== OID_SAN) return bad("bad_names"); // only subjectAltName: nothing else rides along into the certificate
        const octets = parts.at(-1)!;
        if (octets.tag !== 0x04) return bad("malformed");
        const gn = tlv(der, octets.start, octets.end);
        names = kids(der, gn).map((g) => (g.tag === 0x82 ? der.subarray(g.start, g.end).toString("latin1") : "\0other"));
      }
    }
    if (extCount !== 1 || !names || names.length !== 1 || names[0] !== name) return bad("bad_names");
    return { ok: true, publicKey, spkiDer };
  } catch { return bad("malformed"); }
}
