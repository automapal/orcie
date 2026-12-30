// #1659 slice 5 [automapal-orcie-fe-2]: reading GET /api/agents/:id/sharing and GET /api/agents/shared-with-me
// (docs/design/d1659-agent-sharing.md §10). Only the contract's keys are kept; a malformed row is left out. A row's cells
// are made consistent (talk needs see, execute needs talk) so the panel never shows a state the PUT would refuse. Names are
// trimmed, cut to 200 characters and stripped of control characters; they are shown as text only.
import { SHARING_MAX_ROWS, type AgentSharing, type Grants, type SharedWithMe, type SharedWithMeAgent, type SharingRow } from "./contract";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const text = (v: unknown): string | undefined => (typeof v === "string" ? v.replace(CONTROL, "").trim().slice(0, 200) : undefined);
const id = (v: unknown): string | undefined => (typeof v === "string" && ID.test(v) ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const list = <T,>(x: unknown, of: (y: unknown) => T | undefined): T[] =>
  Array.isArray(x) ? x.slice(0, SHARING_MAX_ROWS).flatMap((y) => { const r = of(y); return r ? [r] : []; }) : [];

/** The cells, made consistent: execute needs talk and talk needs see (§3). Not an object or a non-boolean cell: undefined. */
export function grantsOf(v: unknown): Grants | undefined {
  const o = rec(v);
  if (!o || typeof o.see !== "boolean" || typeof o.talk !== "boolean" || typeof o.execute !== "boolean") return undefined;
  const see = o.see, talk = see && o.talk, execute = talk && o.execute;
  return { see, talk, execute };
}

function rowOf(v: unknown): SharingRow | undefined {
  const o = rec(v), g = grantsOf(v), rid = id(o?.id), name = text(o?.name);
  return o && g && rid && name !== undefined ? { id: rid, name: name || rid, ...g } : undefined;
}

function peerOf(v: unknown): AgentSharing["peers"][number] | undefined {
  const o = rec(v), peerId = id(o?.peerId), name = text(o?.name);
  return peerId && name !== undefined ? { peerId, name: name || peerId } : undefined;
}

/** A missing or malformed `canEdit` reads as false: the panel is then read-only, and the server decides anyway. */
export function agentSharingOf(raw: unknown): AgentSharing {
  const o = rec(raw);
  const workspace = o?.workspace === null || o?.workspace === undefined ? null : grantsOf(o.workspace) ?? null;
  return { people: list(o?.people, rowOf), rooms: list(o?.rooms, rowOf), workspace, peers: list(o?.peers, peerOf), canEdit: o?.canEdit === true };
}

function sharedAgentOf(v: unknown): SharedWithMeAgent | undefined {
  const o = rec(v);
  if (!o) return undefined;
  const aid = id(o.id), name = text(o.name), role = text(o.role) ?? "", grants = grantsOf(o.grants);
  const via = o.via === "person" || o.via === "workspace" || o.via === "room" ? o.via : undefined;
  if (!aid || name === undefined || !grants || !via) return undefined;
  const rooms = via === "room" && Array.isArray(o.rooms) ? o.rooms.slice(0, SHARING_MAX_ROWS).flatMap((r) => { const t = id(r); return t ? [t] : []; }) : undefined;
  return { id: aid, name: name || aid, role, grants, via, ...(rooms ? { rooms } : {}) };
}

/** One row per agent (the server combines the grants per agent, PR 1755); a repeated id keeps its first row. */
export function sharedWithMeOf(raw: unknown): SharedWithMe {
  const seen = new Set<string>();
  return { agents: list(rec(raw)?.agents, sharedAgentOf).filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true))) };
}
