import { timingSafeEqual } from "node:crypto";

export type Headers = Record<string, string | string[] | undefined>;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const isLoopback = (addr?: string) => LOOPBACK.has(addr ?? "");

const PROXY_HDR = /^(cf-|x-forwarded-|forwarded$|x-real-ip$|true-client-ip$|via$|x-original-)/i;
export const hasProxyHeaders = (h: Headers) => Object.keys(h).some((k) => PROXY_HDR.test(k));

export const cookieName = (publicMode: boolean) => (publicMode ? "__Host-orcie_sid" : "orcie_sid");
export function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of (header ?? "").split(";")) { const i = p.indexOf("="); if (i > 0) { const k = p.slice(0, i).trim(); if (k && !(k in out)) out[k] = p.slice(i + 1).trim(); } }
  return out;
}
export const sessionCookie = (token: string, publicMode: boolean, maxAgeS = 7 * 86400) =>
  `${cookieName(publicMode)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${publicMode ? "; Secure" : ""}`;
export const clearCookie = (publicMode: boolean) => `${cookieName(publicMode)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${publicMode ? "; Secure" : ""}`;

const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function serviceTokenOk(r: { token: string | null; authorization?: string; host?: string; peer?: string; headers: Headers; port: number }): boolean {
  if (!r.token) return false;
  const t = /^Bearer (\S+)$/.exec(r.authorization ?? "")?.[1]; if (!t) return false;
  if (!isLoopback(r.peer) || hasProxyHeaders(r.headers)) return false;
  if (r.host !== `localhost:${r.port}` && r.host !== `127.0.0.1:${r.port}`) return false;
  return eq(t, r.token);
}

export const csrfOk = (sessionCsrf: string, header: unknown) => typeof header === "string" && header.length > 0 && eq(sessionCsrf, header);

export function mutationOk(r: { method: string; origin?: string; allowedOrigins?: string[]; csrfHeader?: unknown; sessionCsrf: string; service: boolean }) {
  const m = r.method.toUpperCase(); if (m === "GET" || m === "HEAD") return null;
  if (r.service) return null;
  if (!r.origin) return { status: 403, error: "origin required" };
  if (r.allowedOrigins && !r.allowedOrigins.includes(r.origin.toLowerCase())) return { status: 403, error: "forbidden origin" }; 
  if (!csrfOk(r.sessionCsrf, r.csrfHeader)) return { status: 403, error: "bad csrf token" };
  return null;
}
