// TOTP (RFC 6238 over RFC 4226): SHA-1, 6 digits, 30-second steps. Pure; time comes from the caller's clock.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_STEP_MS = 30_000;
export function base32Encode(buf) {
    let bits = 0, v = 0, out = "";
    for (const b of buf) {
        v = (v << 8) | b;
        bits += 8;
        while (bits >= 5) {
            out += B32[(v >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0)
        out += B32[(v << (5 - bits)) & 31];
    return out;
}
export function base32Decode(s) {
    let bits = 0, v = 0;
    const out = [];
    for (const c of s) {
        const i = B32.indexOf(c);
        if (i < 0)
            throw new Error("not base32");
        v = (v << 5) | i;
        bits += 5;
        if (bits >= 8) {
            out.push((v >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}
/** A new secret: 20 random bytes, 32 base32 characters. */
export const newTotpSecret = () => base32Encode(randomBytes(20));
export const stepAt = (ms) => Math.floor(ms / TOTP_STEP_MS);
export function codeAt(secret, step) {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(step));
    const h = createHmac("sha1", secret).update(msg).digest();
    const o = h[h.length - 1] & 15;
    return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/**
 * The step that `code` matches among the previous, current and next step, and that is later than `lastUsedStep`; undefined if
 * none. Every candidate is compared, in constant time, so the timing does not show which step matched.
 */
export function matchStep(secret, code, nowMs, lastUsedStep) {
    if (!/^[0-9]{6}$/.test(code))
        return undefined;
    const now = stepAt(nowMs);
    let found;
    for (const s of [now - 1, now, now + 1]) {
        const ok = timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(code));
        if (ok && s > lastUsedStep && found === undefined)
            found = s;
    }
    return found;
}
export function otpauthUri(secret, account) {
    const label = encodeURIComponent(`Orcie:${account}`);
    return `otpauth://totp/${label}?secret=${secret}&issuer=Orcie&algorithm=SHA1&digits=6&period=30`;
}
