// D144: loading the home-network TLS key and certificate. The key is the server's own (it made it, the cloud never sees it) and is held to
// the vault's file rules: a regular file, mode 0600 (no group or other bits), owned by the user the server runs as. A key that is looser,
// someone else's, unreadable, not a key, or that doesn't belong to the certificate is refused, and the reason says which without ever
// carrying a byte of either file. The certificate must name exactly the expected host and not be expired.
// Author: automapal-backend-dev-2.
import { createPrivateKey, X509Certificate } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";

export type TlsRefusal = "key_missing" | "key_not_a_file" | "key_permissions" | "key_owner" | "key_unreadable" | "key_invalid" | "cert_missing" | "cert_invalid" | "cert_name" | "cert_expired" | "cert_key_mismatch";
export type TlsCreds = { readonly key: string; readonly cert: string; readonly notAfter: number };
export type TlsLoad = { readonly ok: true; readonly creds: TlsCreds } | { readonly ok: false; readonly why: TlsRefusal };

export interface TlsLoadOptions {
  readonly keyFile: string;
  readonly certFile: string;
  /** The one name the certificate must be valid for. */
  readonly name: string;
  readonly now: number;
  /** Tests only: the uid the key must belong to (default: the process's own). */
  readonly uid?: number;
}

export function loadLanTls(o: TlsLoadOptions): TlsLoad {
  let st;
  try { st = lstatSync(o.keyFile); } catch { return { ok: false, why: "key_missing" }; }
  if (!st.isFile()) return { ok: false, why: "key_not_a_file" }; // a symlink is refused too: lstat does not follow it
  if ((st.mode & 0o077) !== 0) return { ok: false, why: "key_permissions" };
  const uid = o.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
  if (uid !== undefined && st.uid !== uid) return { ok: false, why: "key_owner" };
  let key: string;
  try { key = readFileSync(o.keyFile, "utf8"); } catch { return { ok: false, why: "key_unreadable" }; }
  let priv;
  try { priv = createPrivateKey(key); } catch { return { ok: false, why: "key_invalid" }; }
  let cert: string;
  try { cert = readFileSync(o.certFile, "utf8"); } catch { return { ok: false, why: "cert_missing" }; }
  let x: X509Certificate;
  try { x = new X509Certificate(cert); } catch { return { ok: false, why: "cert_invalid" }; }
  if (x.checkHost(o.name) === undefined) return { ok: false, why: "cert_name" };
  const notAfter = Date.parse(x.validTo);
  if (!(Date.parse(x.validFrom) <= o.now) || !(notAfter > o.now)) return { ok: false, why: "cert_expired" };
  if (!x.checkPrivateKey(priv)) return { ok: false, why: "cert_key_mismatch" };
  return { ok: true, creds: { key, cert, notAfter } };
}
