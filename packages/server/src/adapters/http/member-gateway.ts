// [Codex] A local operator can delegate scoped member messaging to an identity gateway.
// No automatic browser access, owner impersonation, user-selected person id or email matching.
import { createHash, timingSafeEqual } from "node:crypto";
import { isValidId } from "@orcie/contract";
import type { IncomingHttpHeaders } from "node:http";

export type Gateway = { id: string; tokenHash: string; rooms: string[]; post: boolean; activity?: boolean; nativeGrants?: boolean; login?: { port: number; label: string } };
export function parseGateways(value: string): Gateway[] {
  const rows = JSON.parse(value);
  if (!Array.isArray(rows) || rows.some(g => !g || !isValidId(g.id)
    || typeof g.tokenHash !== "string" || !/^[a-f0-9]{64}$/.test(g.tokenHash)
    || !Array.isArray(g.rooms) || !g.rooms.length || !g.rooms.every(isValidId)
    || (g.nativeGrants !== undefined && (typeof g.nativeGrants !== "boolean" || (g.nativeGrants && !g.login)))
    || (g.activity !== undefined && (typeof g.activity !== "boolean" || (g.activity && !g.login)))
    || typeof g.post !== "boolean" || (g.login !== undefined && (!g.login || !g.post || !Number.isInteger(g.login.port)
      || g.login.port < 1 || g.login.port > 65535 || typeof g.login.label !== "string" || !g.login.label.trim() || g.login.label.length > 64)))
    || new Set(rows.map(g => g.id)).size !== rows.length
    || new Set(rows.map(g => g.tokenHash)).size !== rows.length) throw Error("Invalid member gateway configuration");
  if (rows.filter(g => g.login).length > 1) throw Error("Only one local sign-in gateway is supported");
  return rows;
}

export function gatewayIdentity(gateways: Gateway[], headers: IncomingHttpHeaders, method: string,
  pattern: string | undefined, room: string | undefined) {
  const subject = headers["x-orcie-subject"], name = headers["x-orcie-display"];
  const token = /^Bearer ([a-zA-Z0-9_-]{43,128})$/.exec(headers.authorization ?? "")?.[1];
  if (!token || headers.origin !== undefined || headers.cookie !== undefined || headers["sec-fetch-site"] !== undefined
      || pattern !== "/api/conversations/:id/messages" || !room || !isValidId(room)
      || typeof subject !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(subject)
      || typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,320}$/.test(name)) return;
  const digest = createHash("sha256").update(token).digest();
  const g = gateways.find(x => timingSafeEqual(Buffer.from(x.tokenHash, "hex"), digest));
  if (!g || !g.rooms.includes(room) || !(method === "GET" || (method === "POST" && g.post))) return;
  const display = Buffer.from(name, "base64url").toString("utf8").trim();
  if (!display || display.length > 60 || /[\p{Cc}\p{Cf}\uFFFD]/u.test(display)) return;
  return { source: g.id, subject, display, rooms: g.rooms, post: g.post };
}
