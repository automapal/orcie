export type Role = "owner" | "member";
export type User = { id: number; role: Role; status: "pending" | "approved" | "disabled"; readOnly: boolean; agents: string[]; rooms: string[]; mfaOk: boolean; canSend?: boolean };
export type Policy =
  | { kind: "public" }            
  | { kind: "me" }                
  | { kind: "mfa" }               
  | { kind: "owner" }             
  | { kind: "filtered" }          
  | { kind: "conv"; id: string; write: boolean }
  | { kind: "agent"; id: string; write: boolean };

export const PUBLIC_PATHS = new Set(["/manifest.webmanifest", "/sw.js", "/app.js", "/app.css", "/vendor/qr.js", "/healthz", "/login", "/auth/google/start", "/auth/google/callback", "/auth/stub", "/auth/owner-link"]);
export const PUBLIC_ICON = /^\/icons\/[A-Za-z0-9._-]+\.png$/;

export function safePath(url: string): string | null {
  const p = url.split("?")[0].split("#")[0];
  if (!p.startsWith("/") || /%(2f|5c|00)/i.test(p) || p.includes("\\") || p.includes("//") || /(^|\/)\.\.?(\/|$)/.test(p) || /%2e/i.test(p)) return null;
  try { decodeURIComponent(p); } catch { return null; }
  return p;
}

export function classify(method: string, rawUrl: string): Policy {
  const url = safePath(rawUrl); if (url === null) return { kind: "owner" }; 
  const m = method.toUpperCase(), get = m === "GET" || m === "HEAD";
  if (m === "POST" && url === "/auth/app/exchange") return { kind: "public" }; 
  if (PUBLIC_PATHS.has(url) || (get && PUBLIC_ICON.test(url))) return { kind: "public" };
  if (get && (url === "/" || url === "/index.html" || /^\/(dm|room)\/[^/]+$/.test(url))) return { kind: "public" }; 
  if (get && url === "/api/me") return { kind: "me" };
  if (url === "/api/mfa" || url.startsWith("/api/mfa/")) return { kind: "mfa" }; 
  if (m === "POST" && url === "/auth/logout") return { kind: "me" };
  if (get && (url === "/api/events" || url === "/api/state" || url === "/api/search" || url === "/api/activity")) return { kind: "filtered" };
  let r: RegExpMatchArray | null;
  if ((r = url.match(/^\/api\/conversations\/([^/]+)$/)) && get) return { kind: "conv", id: decodeURIComponent(r[1]), write: false };
  if ((r = url.match(/^\/api\/conversations\/([^/]+)\/threads\/(\d{1,9})$/)) && get) return { kind: "conv", id: decodeURIComponent(r[1]), write: false };
  if ((r = url.match(/^\/api\/conversations\/([^/]+)\/messages$/)) && m === "POST") return { kind: "conv", id: decodeURIComponent(r[1]), write: true };
  if ((r = url.match(/^\/api\/agents\/([^/]+)\/cancel$/)) && m === "POST") return { kind: "agent", id: decodeURIComponent(r[1]), write: true };
  return { kind: "owner" };
}

export const canSeeAgent = (u: User, name: string) => u.status === "approved" && (u.role === "owner" || u.agents.includes(name));
export function canSeeConv(u: User, convId: string, _members: string[] = [], kind?: string) {
  if (u.status !== "approved") return false;
  if (u.role === "owner") return true;
  if (kind === "dm" || convId.startsWith("dm:")) return false; 
  return u.rooms.includes(convId); 
}

export type Verdict = { ok: true } | { ok: false; status: 401 | 403 | 404; error: string };
const NOT_FOUND: Verdict = { ok: false, status: 404, error: "not found" }; 
export function authorize(u: User | null, p: Policy, lookup: { convKind?: (id: string) => string | undefined } = {}): Verdict {
  if (p.kind === "public") return { ok: true };
  if (!u) return { ok: false, status: 401, error: "login required" };
  if (p.kind === "me") return { ok: true };
  if (p.kind === "mfa") return u.role === "owner" && u.status === "approved" ? { ok: true } : { ok: false, status: 403, error: "owner only" };
  if (u.status !== "approved") return { ok: false, status: 403, error: "pending approval" };
  if (u.role === "owner") return u.mfaOk ? { ok: true } : { ok: false, status: 403, error: "2fa required" };
  if (p.kind === "owner") return { ok: false, status: 403, error: "forbidden" };
  if (p.kind === "filtered") return { ok: true };
  if (p.kind === "conv") { if (!canSeeConv(u, p.id, [], lookup.convKind?.(p.id))) return NOT_FOUND; }
  else if (!canSeeAgent(u, p.id)) return NOT_FOUND;
  if (p.write && u.readOnly) return { ok: false, status: 403, error: "read-only" };
  return { ok: true };
}
