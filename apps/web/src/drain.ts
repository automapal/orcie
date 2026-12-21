// #453: upgrade drain state, shared by GET /api/drain and the owner-only `server-drain` stream event:
// `{ draining, running: [{ agentId, name }] }` while Orcie waits for running turns before an update/restart.
import { isValidId } from "./contract";

export interface DrainTurn { readonly agentId: string; readonly name: string }
export interface ServerDrain { readonly draining: boolean; readonly running: readonly DrainTurn[] }

const CLEAN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const cleanName = (v: unknown): string => (typeof v === "string" ? v.replace(CLEAN, "").trim().slice(0, 80) : "");

/** Strict rebuild: a malformed payload is ignored, a malformed running entry is dropped, and names are plain text only. */
export function normalizeServerDrain(raw: unknown): ServerDrain | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o["draining"] !== "boolean") return undefined;
  const list = Array.isArray(o["running"]) ? o["running"] : [];
  const seen = new Set<string>();
  const running: DrainTurn[] = [];
  for (const item of list) {
    if (running.length >= 100) break;
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const agentId = typeof r["agentId"] === "string" && isValidId(r["agentId"]) ? r["agentId"] : undefined;
    const name = cleanName(r["name"]);
    if (!agentId || !name || seen.has(agentId)) continue;
    seen.add(agentId);
    running.push({ agentId, name });
  }
  return { draining: o["draining"], running };
}
