// D109: password hashing with Node's built-in scrypt (the shipped node@22 has no crypto.argon2; no new dependency). A stored hash is
// `scrypt$<log2 N>$<r>$<p>$<salt b64>$<key b64>`; the parameters travel with it, so they can be raised later.
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const SCRYPT = { logN: 17, r: 8, p: 1, saltBytes: 16, keyBytes: 32 } as const;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;
/** A short list of the passwords everyone tries first, compared lower-case. Not a strength meter: the length rule does the work. */
const COMMON = new Set(["password1234", "passwordpassword", "123456789012", "1234567890123", "qwertyuiop12", "qwertyuiopasdf", "iloveyou1234", "letmein123456", "welcome12345", "welcome123456",
  "administrator", "adminadminadmin", "changeme1234", "changemenow", "password12345", "password123456", "p@ssw0rd1234", "passw0rd1234", "abcdefgh1234", "abcd12345678", "11111111111111", "000000000000",
  "123456123456", "123123123123", "qazwsxedcrfv", "1q2w3e4r5t6y", "zaq12wsxcde3", "trustno1trustno1", "orcieorcieorcie", "automapalorcie", "monkey123456", "dragon123456", "football1234", "baseball1234"]);

export type PasswordRefusal = "password_too_short" | "password_too_long" | "password_too_common";
/** Whether the password may be set, or why not. Length counts characters as typed (code points). */
export function passwordRefusal(p: unknown): PasswordRefusal | undefined {
  if (typeof p !== "string") return "password_too_short";
  const n = [...p].length;
  if (n < PASSWORD_MIN) return "password_too_short";
  if (n > PASSWORD_MAX) return "password_too_long";
  if (COMMON.has(p.toLowerCase()) || /^(.)\1+$/.test(p)) return "password_too_common";
  return undefined;
}

const derive = (password: string, salt: Buffer, logN: number, r: number, p: number, keyBytes: number) =>
  new Promise<Buffer>((ok, bad) => scrypt(password.normalize("NFKC"), salt, keyBytes, { N: 2 ** logN, r, p, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? bad(e) : ok(k))));

/** `logN` is for tests only (the server's `passwordLogN`): the stored hash carries it, so verifying needs no option.
 * Production always uses SCRYPT.logN. [automapal-orcie-be-2] */
export async function hashPassword(password: string, logN: number = SCRYPT.logN): Promise<string> {
  const salt = randomBytes(SCRYPT.saltBytes);
  const key = await derive(password, salt, logN, SCRYPT.r, SCRYPT.p, SCRYPT.keyBytes);
  return ["scrypt", logN, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

/** Whether `password` matches `stored`; a malformed or unknown-format hash never matches. Compared in constant time. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, logN, r, p, salt, key] = stored.split("$");
  if (alg !== "scrypt" || !logN || !r || !p || !salt || !key) return false;
  const [n, rr, pp] = [Number(logN), Number(r), Number(p)];
  if (!(n >= 12 && n <= 20 && rr >= 1 && rr <= 32 && pp >= 1 && pp <= 4)) return false;
  const want = Buffer.from(key, "base64");
  if (want.length < 16 || want.length > 64) return false;
  const got = await derive(password, Buffer.from(salt, "base64"), n, rr, pp, want.length);
  return timingSafeEqual(got, want);
}

/** A hash nobody knows the password of, for an unknown email: the same work as a real check, so the time says nothing. */
const dummies = new Map<number, Promise<string>>();
export const dummyHash = (logN: number = SCRYPT.logN) => {
  let d = dummies.get(logN);
  if (!d) dummies.set(logN, d = hashPassword(randomBytes(24).toString("base64"), logN));
  return d;
};
