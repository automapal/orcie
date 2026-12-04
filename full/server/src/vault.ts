import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const key = (secret: string) => Buffer.from(hkdfSync("sha256", Buffer.from(secret), Buffer.alloc(0), "orcie-vault-v1", 32));
export function seal(secret: string, plain: string): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key(secret), iv), enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${enc.toString("base64")}`;
}
export function open(secret: string, sealed: string): string {
  const [v, iv, tag, enc] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || enc === undefined) throw new Error("unreadable vault entry");
  const d = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(iv, "base64")); d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
}
export function redact(text: string, secrets: { service: string; secret: string }[]): string {
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.secret.length - a.secret.length)) if (s.secret.length >= 6 && out.includes(s.secret)) out = out.split(s.secret).join(`[password:${s.service}]`);
  return out;
}
const bad = (v: unknown, max: number) => typeof v !== "string" || !v.trim() || v.length > max;
export function checkEntry(b: any, creating: boolean): string | null {
  if (bad(b.service, 80)) return "service name required (up to 80 characters)";
  if (b.account !== undefined && typeof b.account !== "string") return "account must be text";
  if (creating && bad(b.password, 2000)) return "password required";
  if (!creating && b.password !== undefined && bad(b.password, 2000)) return "password cannot be empty";
  if (b.agents !== undefined && (!Array.isArray(b.agents) || b.agents.some((x: unknown) => typeof x !== "string"))) return "agents must be a list of names";
  return null;
}
export const baseEmail = (v: string) => v.trim().toLowerCase().replace(/^([^@+\s]+)\+[^@\s]*@/, "$1@");
export function findEntry<T extends { service: string; account: string }>(rows: T[], want: string): T | undefined {
  const w = want.trim().toLowerCase(), b = baseEmail(want);
  return rows.find((r) => r.service.toLowerCase() === w) ?? rows.find((r) => baseEmail(r.service) === b || baseEmail(r.account) === b);
}
