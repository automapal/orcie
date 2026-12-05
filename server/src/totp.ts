import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const base32 = (buf: Buffer) => { let bits = 0, v = 0, out = ""; for (const b of buf) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(v << (5 - bits)) & 31]; return out; };
export const unbase32 = (s: string) => { let bits = 0, v = 0; const out: number[] = []; for (const c of s.toUpperCase().replace(/=+$/, "")) { const i = B32.indexOf(c); if (i < 0) throw new Error("bad base32"); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };

export const STEP_S = 30;
export const newSecret = () => base32(randomBytes(20)); 
export function hotp(secretB32: string, counter: number): string {
  const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(counter)); const h = createHmac("sha1", unbase32(secretB32)).update(c).digest(), o = h[h.length - 1] & 15;
  return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1_000_000).padStart(6, "0");
}
export const stepOf = (nowMs: number) => Math.floor(nowMs / 1000 / STEP_S);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function verifyCode(secretB32: string, code: string, nowMs: number): number | null {
  if (!/^\d{6}$/.test(code)) return null; const t = stepOf(nowMs); let hit: number | null = null;
  for (const s of [t - 1, t, t + 1]) if (same(hotp(secretB32, s), code) && hit === null) hit = s;
  return hit;
}
export const otpauthUrl = (secretB32: string, account: string, issuer = "Orcie") => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_S}`;

const key = (serverSecret: string) => Buffer.from(hkdfSync("sha256", Buffer.from(serverSecret), Buffer.alloc(0), "orcie-totp-v1", 32));
export function seal(serverSecret: string, plain: string): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key(serverSecret), iv), enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `t1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${enc.toString("base64")}`;
}
export function open(serverSecret: string, sealed: string): string {
  const [v, iv, tag, enc] = sealed.split("."); if (v !== "t1" || !iv || !tag || enc === undefined) throw new Error("unreadable totp secret");
  const d = createDecipheriv("aes-256-gcm", key(serverSecret), Buffer.from(iv, "base64")); d.setAuthTag(Buffer.from(tag, "base64")); return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
}

export const RECOVERY_RE = /^[a-z2-7]{4}-[a-z2-7]{4}$/;
export function newRecoveryCodes(n = 10): string[] { return Array.from({ length: n }, () => { const s = base32(randomBytes(5)).toLowerCase(); return `${s.slice(0, 4)}-${s.slice(4, 8)}`; }); }
export const hashRecovery = (serverSecret: string, code: string) => createHmac("sha256", key(serverSecret)).update(`recovery:${code.trim().toLowerCase()}`).digest("hex");
