// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §3, §6, §7, §9, §10, §11): the Channels page's data and the
// pure rules the page and the chat lines use, so they are tested without a DOM. The answer shapes are provisional until slice 2's
// server routes land; every parser drops what it doesn't know, so a wrong shape shows nothing instead of something wrong.
import { PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_CHAT_CHANNEL_LIMITS, type MessageView } from "./contract";
import { bindingFilesOf, type ChannelBindingFiles } from "./channelFiles";

export type ChannelGrant = "discuss" | "execute";
export type ChannelSenders = "all" | "listed";
export type ChannelBindingState = "pairing" | "on" | "revoked" | "broken";
export type ChannelBroken = "no_agent" | "no_room";
export type ChannelMode = "agent" | "room";

export interface ChannelSenderRule {
  readonly ruleId: string;
  readonly rule: "allow" | "block";
  /** The owner's name for the sender (plain text). */
  readonly label: string;
}

export interface ChannelBinding {
  readonly bindingId: string;
  readonly channelId: string;
  readonly groupLabel: string;
  /** #2035 §15.1: a `room` binding has no room until it pairs. */
  readonly conversationId?: string;
  /** The bound agent (`agent` mode), or the room's default agent (`room` mode), absent when it has none. */
  readonly agentId?: string;
  /** #2035 §15.1: `room` bindings make their own room on pairing; `agent` is the one-agent form before it. */
  readonly mode: ChannelMode;
  /** `room` mode: the agents ticked on the form, in tick order (the first is the default). */
  readonly agentIds?: readonly string[];
  readonly grant: ChannelGrant;
  readonly senders: ChannelSenders;
  readonly state: ChannelBindingState;
  readonly broken?: ChannelBroken;
  /** While `pairing`: when the code stops working. */
  readonly pairExpiresAt?: string;
  /** §3.4: a hook-backed entry's address for this binding. */
  readonly hookAddress?: string;
  readonly lastDeliveryAt?: string;
  readonly deliveredToday: number;
  readonly refusedToday: number;
  readonly rules: readonly ChannelSenderRule[];
  readonly createdAt: string;
  /** #1794 [automapal-orcie-fe-2]: the binding's files rules, when its entry has `files` (provisional shape). */
  readonly files?: ChannelBindingFiles;
}

export interface ChannelAuditLine { readonly at: string; readonly kind: string; readonly detail: string }

export interface PluginChannelsView {
  readonly tenants: readonly string[];
  readonly bindings: readonly ChannelBinding[];
  /** §10: the last 100 `channel.*` lines, newest first. */
  readonly audit: readonly ChannelAuditLine[];
  /** §8: agents whose adapter has no no-tools form, so they refuse guest turns. */
  readonly refusesGuests: readonly string[];
}

/** A new binding's answer: the row, and its pairing code unless the tenant and group were entered by hand. */
export interface ChannelBindingCreated { readonly binding: ChannelBinding; readonly code?: string; readonly expiresAt?: string }

/** #2035 §15.1: no room is picked; pairing makes one with the ticked agents (none is allowed), the first the default. */
export interface NewChannelBinding {
  readonly channelId: string;
  readonly agentIds: readonly string[];
  readonly grant: ChannelGrant;
  readonly senders: ChannelSenders;
  readonly groupLabel: string;
  readonly secrets: Readonly<Record<string, string>>;
}

/** The room badge's line for one binding (GET /api/conversations/:id/channels). */
export interface RoomChannel {
  readonly bindingId: string;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly groupLabel: string;
  readonly state: ChannelBindingState;
  readonly mode: ChannelMode;
  /** #2035 §15.2: a `room` binding's default agent, absent when it has none. */
  readonly agentId?: string;
}

const BINDING_ID = /^[0-9a-f]{32}$/;
const str = (v: unknown): v is string => typeof v === "string";
const count = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** #2035 §15.1: the agents a binding writes to — a `room` binding's ticked agents, else its one agent. */
export function bindingAgents(b: ChannelBinding): readonly string[] {
  if (b.mode === "room") return b.agentIds ?? [];
  return b.agentId !== undefined ? [b.agentId] : [];
}

export function channelBindingOf(v: unknown): ChannelBinding | undefined {
  const b = obj(v);
  if (!b || !str(b.bindingId) || !BINDING_ID.test(b.bindingId) || !str(b.channelId)) return undefined;
  const mode: ChannelMode = b.mode === "room" ? "room" : "agent";
  // An `agent` binding always names its room and agent; a `room` binding may have neither yet.
  if (mode === "agent" && (!str(b.conversationId) || !str(b.agentId))) return undefined;
  if (!str(b.groupLabel) || !str(b.createdAt)) return undefined;
  const grant = b.grant === "execute" ? "execute" : b.grant === "discuss" ? "discuss" : undefined;
  const senders = b.senders === "listed" ? "listed" : b.senders === "all" ? "all" : undefined;
  const state = (["pairing", "on", "revoked", "broken"] as const).find((s) => s === b.state);
  if (!grant || !senders || !state) return undefined;
  const broken = b.broken === "no_agent" || b.broken === "no_room" ? b.broken : undefined;
  const rules = list(b.rules).flatMap((r): ChannelSenderRule[] => {
    const o = obj(r);
    return o && str(o.ruleId) && str(o.label) && (o.rule === "allow" || o.rule === "block") ? [{ ruleId: o.ruleId, rule: o.rule, label: o.label }] : [];
  });
  const files = bindingFilesOf(b.files);
  return {
    bindingId: b.bindingId, channelId: b.channelId, groupLabel: b.groupLabel, ...(str(b.conversationId) ? { conversationId: b.conversationId } : {}), ...(str(b.agentId) ? { agentId: b.agentId } : {}),
    mode, ...(mode === "room" ? { agentIds: [...new Set(list(b.agentIds).filter((a): a is string => str(a) && a !== ""))] } : {}),
    grant, senders, state, ...(state === "broken" && broken ? { broken } : {}),
    ...(state === "pairing" && str(b.pairExpiresAt) ? { pairExpiresAt: b.pairExpiresAt } : {}),
    ...(str(b.hookAddress) ? { hookAddress: b.hookAddress } : {}),
    ...(str(b.lastDeliveryAt) ? { lastDeliveryAt: b.lastDeliveryAt } : {}),
    deliveredToday: count(b.deliveredToday), refusedToday: count(b.refusedToday), rules, createdAt: b.createdAt,
    ...(files ? { files } : {}),
  };
}

export function pluginChannelsOf(v: unknown): PluginChannelsView | undefined {
  const o = obj(v);
  if (!o || !Array.isArray(o.tenants) || !Array.isArray(o.bindings)) return undefined;
  return {
    tenants: o.tenants.filter(str),
    bindings: o.bindings.flatMap((b) => { const x = channelBindingOf(b); return x ? [x] : []; }),
    audit: list(o.audit).flatMap((a): ChannelAuditLine[] => {
      const l = obj(a);
      return l && str(l.at) && str(l.kind) && l.kind.startsWith("channel.") && str(l.detail) ? [{ at: l.at, kind: l.kind, detail: l.detail }] : [];
    }).slice(0, 100),
    refusesGuests: list(o.refusesGuests).filter(str),
  };
}

export function channelBindingCreatedOf(v: unknown): ChannelBindingCreated | undefined {
  const o = obj(v);
  const binding = channelBindingOf(o?.binding);
  if (!o || !binding) return undefined;
  const code = str(o.code) && isPairCode(o.code) ? o.code : undefined;
  return { binding, ...(code ? { code } : {}), ...(code && str(o.expiresAt) ? { expiresAt: o.expiresAt } : {}) };
}

export function roomChannelsOf(v: unknown): RoomChannel[] {
  return list(obj(v)?.channels).flatMap((c): RoomChannel[] => {
    const o = obj(c);
    const state = (["pairing", "on", "revoked", "broken"] as const).find((s) => s === o?.state);
    return o && str(o.bindingId) && BINDING_ID.test(o.bindingId) && str(o.pluginId) && str(o.pluginName) && str(o.groupLabel) && state
      ? [{ bindingId: o.bindingId, pluginId: o.pluginId, pluginName: o.pluginName, groupLabel: o.groupLabel, state,
        mode: o.mode === "room" ? "room" as const : "agent" as const, ...(o.mode === "room" && str(o.agentId) && o.agentId !== "" ? { agentId: o.agentId } : {}) }] : [];
  });
}

/** §3.2: `orcie-` and 8 Crockford base32 characters. */
export const isPairCode = (s: string): boolean => PLUGIN_CHANNEL_PAIR_CODE.test(s);

/** §3.1: a tenant or group id is 1–255 printable ASCII, no spaces. */
const VENDOR_ID = /^[\x21-\x7e]+$/;
export function vendorIdOk(s: string, max: number = PLUGIN_CHAT_CHANNEL_LIMITS.tenantChars): boolean {
  return s.length >= 1 && s.length <= max && VENDOR_ID.test(s);
}

/** §3.1: the group label, 1–40 characters after trimming (counted by code point). */
export function groupLabelOk(s: string): boolean {
  const n = Array.from(s.trim()).length;
  return n >= 1 && n <= PLUGIN_CHAT_CHANNEL_LIMITS.groupLabelChars;
}

/** The tenant list as typed, one per line: trimmed, empty lines dropped, repeats dropped. `bad` holds the lines that fail §3.1. */
export function parseTenants(text: string): { tenants: string[]; bad: string[] } {
  const lines = [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== ""))];
  return { tenants: lines.filter((l) => vendorIdOk(l)), bad: lines.filter((l) => !vendorIdOk(l)) };
}

/** §6.1: a guest sender id, `guest:<binding 32 hex>:<sender 32 hex>`. */
const GUEST_ID = /^guest:([0-9a-f]{32}):([0-9a-f]{32})$/;
export function guestIdOf(senderId: string): { bindingId: string; sender: string } | undefined {
  const m = GUEST_ID.exec(senderId);
  return m ? { bindingId: m[1]!, sender: m[2]! } : undefined;
}

/**
 * The fields slice 2 adds to a message, read without trusting their presence. `senderRole: "guest"` isn't in the contract's union
 * yet, so it is read as a string here.
 */
export interface ChannelMessageFields {
  readonly channel?: { readonly bindingId: string; readonly groupLabel?: string; readonly entryLabel?: string; readonly removed?: boolean };
  /** §7.2, §7.3: on the bound agent's line when its answer didn't go back to the group. */
  readonly channelReply?: { readonly state: "failed" | "limited"; readonly groupLabel?: string };
}

/** §6.1: a guest line. The sender id must be a guest id and the role `guest`; a name alone never makes one. */
export function guestOf(m: Pick<MessageView, "senderId" | "senderRole">): { bindingId: string; sender: string } | undefined {
  return (m.senderRole as string) === "guest" ? guestIdOf(m.senderId) : undefined;
}

export function channelOf(m: MessageView): ChannelMessageFields["channel"] {
  const c = obj((m as unknown as Record<string, unknown>).channel);
  if (!c || !str(c.bindingId) || !BINDING_ID.test(c.bindingId)) return undefined;
  return {
    bindingId: c.bindingId,
    ...(str(c.groupLabel) && c.groupLabel !== "" ? { groupLabel: c.groupLabel } : {}),
    ...(str(c.entryLabel) && c.entryLabel !== "" ? { entryLabel: c.entryLabel } : {}),
    ...(c.removed === true ? { removed: true } : {}),
  };
}

export function channelReplyOf(m: MessageView): ChannelMessageFields["channelReply"] {
  const c = obj((m as unknown as Record<string, unknown>).channelReply);
  if (!c || (c.state !== "failed" && c.state !== "limited")) return undefined;
  return { state: c.state, ...(str(c.groupLabel) && c.groupLabel !== "" ? { groupLabel: c.groupLabel } : {}) };
}

/** Plain text cut to `max` code points, for names a plugin or a vendor chose. */
export function cutText(s: string, max: number): string {
  const flat = s.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
  const cp = Array.from(flat);
  return cp.length <= max ? flat : cp.slice(0, max - 1).join("") + "…";
}

/** The word a binding row's state shows. A disabled plugin wins over `on` and `pairing` (§9 table: kept, shown "plugin disabled"). */
export type ChannelStateWord = "pairing" | "expired" | "on" | "revoked" | "no_agent" | "no_room" | "disabled";
export function bindingStateWord(b: ChannelBinding, pluginEnabled: boolean, now: number): ChannelStateWord {
  if (b.state === "revoked") return "revoked";
  if (b.state === "broken") return b.broken ?? "no_agent";
  if (!pluginEnabled) return "disabled";
  if (b.state === "pairing") return b.pairExpiresAt && Date.parse(b.pairExpiresAt) <= now ? "expired" : "pairing";
  return "on";
}

/** §11: "Pair again" is offered for a pairing row whose code expired. */
export const canPairAgain = (b: ChannelBinding, now: number): boolean =>
  b.state === "pairing" && (!b.pairExpiresAt || Date.parse(b.pairExpiresAt) <= now);
