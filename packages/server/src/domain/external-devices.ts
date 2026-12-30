// #1661 slice 3 [automapal-orcie-fe-2]: the owner's page of external devices (d1661-external-registry.md §5).
// Items are the closed ExternalDeviceItem (@orcie/contract): only the keys in EXTERNAL_DEVICE_ITEM_KEYS, no capabilities, no hello
// time, nothing secret. Ordered by lastSeenAt descending, then deviceId (then agentId, since a device id is unique per agent).
// The cursor is the sort key of the last item, base64url JSON: the next page is the items strictly after it, so a device that
// registers or is seen between pages moves to the front and never shifts or repeats a later page.
import type { ExternalDeviceItem } from "@orcie/contract";
import type { DeviceRecord } from "../adapters/sqlite-external.js";

export const EXTERNAL_DEVICES_PAGE = { defaultLimit: 50, maxLimit: 100, cursorMax: 512 } as const;
/** The "all conversations" session (a device run without --session) has no conversation; it is shown with this id and title. */
export const ALL_CONVERSATIONS = { conversationId: "", conversationTitle: "All conversations" } as const;

type Key = { s: string; d: string; a: string };
const cmp = (x: Key, y: Key): number => (x.s !== y.s ? (x.s > y.s ? -1 : 1) : x.d !== y.d ? (x.d < y.d ? -1 : 1) : x.a < y.a ? -1 : x.a > y.a ? 1 : 0);
const keyOf = (r: DeviceRecord): Key => ({ s: r.lastSeenAt, d: r.deviceId, a: r.agentId });

export function encodeCursor(k: Key): string { return Buffer.from(JSON.stringify(k), "utf8").toString("base64url"); }
export function decodeCursor(c: string): Key | undefined {
  if (c.length < 1 || c.length > EXTERNAL_DEVICES_PAGE.cursorMax || !/^[A-Za-z0-9_-]+$/.test(c)) return undefined;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    const o = v as Record<string, unknown>;
    return Object.keys(o).length === 3 && typeof o["s"] === "string" && typeof o["d"] === "string" && typeof o["a"] === "string" ? { s: o["s"], d: o["d"], a: o["a"] } : undefined;
  } catch { return undefined; }
}

/** The query: `limit` 1..100 (default 50) and an optional `cursor`; undefined for a bad one (400). */
export function devicesQuery(q: URLSearchParams): { limit: number; after?: Key } | undefined {
  const l = q.get("limit"), c = q.get("cursor");
  const limit = l === null ? EXTERNAL_DEVICES_PAGE.defaultLimit : /^\d{1,3}$/.test(l) ? Number(l) : NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > EXTERNAL_DEVICES_PAGE.maxLimit) return undefined;
  if (c === null) return { limit };
  const after = decodeCursor(c);
  return after ? { limit, after } : undefined;
}

export interface DeviceNames { agentName(agentId: string): string; conversationTitle(conversationId: string): string }

export function itemOf(r: DeviceRecord, names: DeviceNames): ExternalDeviceItem {
  return {
    deviceId: r.deviceId, name: r.name, agentId: r.agentId, agentName: names.agentName(r.agentId), clientVersion: r.clientVersion,
    updateAvailable: r.updateAvailable, state: r.state, ...(r.state === "offline" && r.offlineReason ? { offlineReason: r.offlineReason } : {}),
    lastSeenAt: r.lastSeenAt, firstSeenAt: r.firstSeenAt, adapters: r.adapters.map((a) => ({ name: a.name, output: a.output })),
    sessions: r.sessions.map((s) => s.conversationId === null
      ? { ...ALL_CONVERSATIONS, adapter: s.adapter, lastClaimAt: s.lastClaimAt }
      : { conversationId: s.conversationId, conversationTitle: names.conversationTitle(s.conversationId), adapter: s.adapter, lastClaimAt: s.lastClaimAt }),
  };
}

export function devicesPage(all: readonly DeviceRecord[], q: { limit: number; after?: Key }, names: DeviceNames): { items: ExternalDeviceItem[]; nextCursor?: string } {
  const sorted = [...all].sort((x, y) => cmp(keyOf(x), keyOf(y)));
  const rest = q.after ? sorted.filter((r) => cmp(keyOf(r), q.after!) > 0) : sorted;
  const take = rest.slice(0, q.limit);
  const last = take.at(-1);
  return { items: take.map((r) => itemOf(r, names)), ...(last && rest.length > q.limit ? { nextCursor: encodeCursor(keyOf(last)) } : {}) };
}
