// #1661 slice 3 [automapal-orcie-fe-2]: reading GET /api/external/devices (d1661-external-registry.md §5). An item is kept only
// with the closed shape of ExternalDeviceItem (@orcie/contract): a key outside EXTERNAL_DEVICE_ITEM_KEYS is dropped, a malformed
// item is left out, and a malformed session or adapter is left out of its device. Names are trimmed, cut to the contract's limit
// and stripped of control characters; they are shown as text only. An unknown offline reason is dropped (the row says "Offline").
import { EXTERNAL_DEVICE_LIMITS, type ExternalDeviceItem, type ExternalOfflineReason } from "./contract";

export interface ExternalDevicesPage { readonly items: readonly ExternalDeviceItem[]; readonly nextCursor?: string }

const REASONS: readonly ExternalOfflineReason[] = ["client_exit", "upgrading", "upgrade_required", "token_revoked", "timeout"];
const ID = /^[A-Za-z0-9_-]{1,128}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

// §5 calls the cursor opaque: any 1–512 character string without control characters is passed back as given (api.ts encodes it).
const cursorOf = (v: unknown): string | undefined =>
  typeof v === "string" && v.length >= 1 && v.length <= 512 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v) ? v : undefined;

const text = (v: unknown, max: number): string | undefined => (typeof v === "string" ? v.replace(CONTROL, "").trim().slice(0, max) : undefined);
const when = (v: unknown): string | undefined => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined);
const id = (v: unknown): string | undefined => (typeof v === "string" && ID.test(v) ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

// #1745 [automapal-orcie-fe-2]: conversationId "" (that value only) is the "All conversations" session the server sends for a
// device not tied to one conversation; any other id must match ID.
function sessionOf(v: unknown): ExternalDeviceItem["sessions"][number] | undefined {
  const o = rec(v);
  if (!o) return undefined;
  const conversationId = o.conversationId === "" ? "" : id(o.conversationId), conversationTitle = text(o.conversationTitle, 200), adapter = text(o.adapter, EXTERNAL_DEVICE_LIMITS.nameMax);
  const lastClaimAt = o.lastClaimAt === null ? null : when(o.lastClaimAt);
  if (conversationId === undefined || conversationTitle === undefined || adapter === undefined || lastClaimAt === undefined) return undefined;
  return { conversationId, conversationTitle, adapter, lastClaimAt };
}

function adapterOf(v: unknown): ExternalDeviceItem["adapters"][number] | undefined {
  const o = rec(v);
  const name = text(o?.name, EXTERNAL_DEVICE_LIMITS.nameMax), output = text(o?.output, 32);
  return name && output !== undefined ? { name, output } : undefined;
}

export function externalDeviceOf(v: unknown): ExternalDeviceItem | undefined {
  const o = rec(v);
  if (!o) return undefined;
  const deviceId = id(o.deviceId), agentId = id(o.agentId), lastSeenAt = when(o.lastSeenAt), firstSeenAt = when(o.firstSeenAt);
  const name = text(o.name, EXTERNAL_DEVICE_LIMITS.nameMax), agentName = text(o.agentName, 80), clientVersion = text(o.clientVersion, 32);
  const state = o.state === "online" || o.state === "offline" ? o.state : undefined;
  if (!deviceId || !agentId || !lastSeenAt || !firstSeenAt || name === undefined || agentName === undefined || clientVersion === undefined || !state || typeof o.updateAvailable !== "boolean") return undefined;
  const offlineReason = state === "offline" && REASONS.includes(o.offlineReason as ExternalOfflineReason) ? o.offlineReason as ExternalOfflineReason : undefined;
  const list = <T,>(x: unknown, of: (y: unknown) => T | undefined, max: number): T[] => (Array.isArray(x) ? x.slice(0, max).flatMap((y) => { const r = of(y); return r ? [r] : []; }) : []);
  return {
    deviceId, name, agentId, agentName, clientVersion, updateAvailable: o.updateAvailable, state, ...(offlineReason ? { offlineReason } : {}),
    lastSeenAt, firstSeenAt, adapters: list(o.adapters, adapterOf, EXTERNAL_DEVICE_LIMITS.adaptersMax), sessions: list(o.sessions, sessionOf, EXTERNAL_DEVICE_LIMITS.sessionsMax),
  };
}

export function externalDevicesPageOf(raw: unknown): ExternalDevicesPage {
  const o = rec(raw);
  const items = Array.isArray(o?.items) ? o.items.flatMap((v) => { const d = externalDeviceOf(v); return d ? [d] : []; }) : [];
  const nextCursor = cursorOf(o?.nextCursor);
  return { items, ...(nextCursor ? { nextCursor } : {}) };
}
