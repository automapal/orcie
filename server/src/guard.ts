import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type GuardInput = { method?: string; host?: string; origin?: string; contentType?: string; hasBody?: boolean };
export function parsePublicHost(v: string): string {
  const h = String(v).trim().toLowerCase();
  if (h.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(h)) throw new Error(`ORCIE_PUBLIC_HOST "${v}" must be one exact host name such as orcie.example.com (no scheme, port, path, wildcard or IP address)`);
  return h;
}
export const isPublicHost = (host: string | undefined, publicHost?: string) => !!publicHost && String(host ?? "").toLowerCase() === publicHost;
function allowed(port: number, host: string | undefined, publicHost?: string) {
  const local = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (isPublicHost(host, publicHost)) return { ok: true, origins: [`https://${publicHost}`] };
  return { ok: !!host && local.includes(host), origins: local.map((h) => `http://${h}`) };
}
export function guard(port: number, r: GuardInput, publicHost?: string): { status: number; error: string } | null {
  const a = allowed(port, r.host, publicHost);
  if (!a.ok) return { status: 403, error: "forbidden host" };
  const m = (r.method ?? "GET").toUpperCase();
  if (m !== "GET" && m !== "HEAD") {
    if (r.origin !== undefined && !a.origins.includes(r.origin.toLowerCase())) return { status: 403, error: "forbidden origin" };
    if (!/^application\/json\b/i.test(r.contentType ?? "")) return { status: 415, error: "content-type must be application/json" };
  }
  return null;
}

export function loadSecret(file: string): string {
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const s = randomBytes(32).toString("hex"); writeFileSync(file, s, { mode: 0o600 }); chmodSync(file, 0o600); return s;
}
export const agentToken = (secret: string, name: string) => createHmac("sha256", secret).update(`orcie-agent:${name}`).digest("hex");
export function identify(secret: string, names: string[], authorization?: string): string | null {
  const t = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1]; if (!t) return null;
  const tb = Buffer.from(t);
  let who: string | null = null;
  for (const n of names) { const eb = Buffer.from(agentToken(secret, n)); if (eb.length === tb.length && timingSafeEqual(eb, tb)) who = n; } 
  return who;
}

export function wsGuard(port: number, r: { host?: string; origin?: string; peer?: string }, publicHost?: string): { status: number; error: string } | null {
  const a = allowed(port, r.host, publicHost);
  if (!a.ok) return { status: 403, error: "forbidden host" };
  if (!r.origin || !a.origins.includes(r.origin.toLowerCase())) return { status: 403, error: "forbidden origin" };
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(r.peer ?? "")) return { status: 403, error: "loopback only" }; 
  return null;
}
