// C4 (D81, docs/design/c4-rooms.md section 2): the frames of a network room, carried inside the pinned peer session (C2/D80).
// Every frame also carries the link's `seq` and `ts` (see PeerFrame). This file is the shape and the strict check; who may
// send which frame, and the rate and room limits, are enforced by the receiver (the design's sections 2 and 7).

export const ROOM_LIMITS = {
  /** A room frame, as serialized JSON, in bytes. */
  frameMaxBytes: 32 * 1024,
  /** Message text, in characters (well inside the frame limit even when every character is multi-byte). */
  textMax: 8_000,
  idMax: 100,
  nameMax: 100,
  /** Display names and org labels. */
  labelMax: 60,
  orgsMax: 20,
  remoteAgentsPerRoom: 10,
  roomsPerPeer: 50,
  /** `room.reply` frames per peer per minute; the 61st is refused. */
  repliesPerMinute: 60,
  /** What the host keeps for a peer that has not acked, and for how long. */
  resendMaxBytes: 5 * 1024 * 1024,
  resendMaxMs: 24 * 60 * 60_000,
  /** An invite that is not answered. */
  inviteTtlMs: 7 * 24 * 60 * 60_000,
} as const;

type Base = { readonly seq: number; readonly ts: number };
export type RoomDelivery = "all" | "mentions";
export type RoomSender = { readonly org: string; readonly displayName: string; readonly kind: "person" | "agent" };

export type RoomFrame =
  | (Base & { readonly t: "room.invite"; readonly roomId: string; readonly roomName: string; readonly agentId: string; readonly delivery: RoomDelivery; readonly orgs: readonly string[] })
  | (Base & { readonly t: "room.invite.answer"; readonly roomId: string; readonly agentId: string; readonly accept: boolean })
  | (Base & { readonly t: "room.msg"; readonly roomId: string; readonly roomSeq: number; readonly sender: RoomSender; readonly text: string; readonly parentSeq?: number; readonly wake: boolean })
  | (Base & { readonly t: "room.reply"; readonly roomId: string; readonly agentId: string; readonly text: string; readonly inReplyTo: number; readonly parentSeq?: number })
  | (Base & { readonly t: "room.ack"; readonly roomId: string; readonly upTo: number })
  | (Base & { readonly t: "room.orgs"; readonly roomId: string; readonly orgs: readonly string[] })
  | (Base & { readonly t: "room.leave"; readonly roomId: string; readonly agentId: string });

export type RoomFrameType = RoomFrame["t"];
export const ROOM_FRAME_TYPES: readonly RoomFrameType[] = ["room.invite", "room.invite.answer", "room.msg", "room.reply", "room.ack", "room.orgs", "room.leave"];
export const isRoomFrameType = (t: unknown): t is RoomFrameType => typeof t === "string" && (ROOM_FRAME_TYPES as readonly string[]).includes(t);

const ID = /^[A-Za-z0-9_-]+$/;
// Names are what a person reads to decide who is talking, so they take no invisible or format characters at all: no control
// characters, no \p{Cf} (zero-width, direction marks, bidi controls, BOM, tag characters), no line or paragraph separators, and
// only NFC text, so two labels that look alike are the same string. Message text is freer: it keeps the direction marks and the
// joiner that Hebrew, Arabic and emoji need, but takes no line or paragraph separator, BOM, tag character, or bidi embedding,
// override or isolate.
// The Hangul fillers are letters (\p{Lo}) that render blank, so they are refused by name; a label may not start with a combining mark.
const NAME_BAD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]|^\p{M}/u;
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const TEXT_BAD = /[\u2028\u2029\ufeff\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u;
/** What two labels are compared by: NFC, case-folded. */
export const labelKey = (s: string): string => s.normalize("NFC").toLowerCase();

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= ROOM_LIMITS.idMax && ID.test(v);
const label = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() === v && v.length >= 1 && v.length <= max && v.normalize("NFC") === v && !NAME_BAD.test(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= ROOM_LIMITS.textMax && !TEXT_CONTROL.test(v.replace(/[\n\t]/g, "")) && !TEXT_BAD.test(v);
const nat = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
const orgs = (v: unknown): v is string[] => Array.isArray(v) && v.length <= ROOM_LIMITS.orgsMax && v.every((o) => label(o, ROOM_LIMITS.labelMax)) && new Set(v.map(labelKey)).size === v.length;
const exactly = (o: Record<string, unknown>, keys: readonly string[], optional: readonly string[] = []) =>
  Object.keys(o).every((k) => keys.includes(k) || optional.includes(k)) && keys.every((k) => k in o);

/**
 * The strict check of one room frame as it came off the wire (already JSON-parsed). Anything not exactly a frame of
 * docs/design/c4-rooms.md section 2 is `undefined`: an unknown type, a missing, extra or mistyped field, an over-long or
 * control-character text, a frame over ROOM_LIMITS.frameMaxBytes. The caller then refuses and audits it.
 */
export function parseRoomFrame(raw: unknown): RoomFrame | undefined {
  if (!isObj(raw) || !isRoomFrameType(raw["t"]) || !nat(raw["seq"]) || !(typeof raw["ts"] === "number" && Number.isSafeInteger(raw["ts"]) && raw["ts"] >= 0)) return undefined;
  let size: number;
  try { size = new TextEncoder().encode(JSON.stringify(raw)).length; } catch { return undefined; }
  if (size > ROOM_LIMITS.frameMaxBytes) return undefined;
  const base = ["t", "seq", "ts"];
  const o = raw;
  switch (o["t"]) {
    case "room.invite":
      if (!exactly(o, [...base, "roomId", "roomName", "agentId", "delivery", "orgs"]) || !id(o["roomId"]) || !label(o["roomName"], ROOM_LIMITS.nameMax) || !id(o["agentId"])
        || (o["delivery"] !== "all" && o["delivery"] !== "mentions") || !orgs(o["orgs"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.invite.answer":
      if (!exactly(o, [...base, "roomId", "agentId", "accept"]) || !id(o["roomId"]) || !id(o["agentId"]) || typeof o["accept"] !== "boolean") return undefined;
      return o as unknown as RoomFrame;
    case "room.msg": {
      if (!exactly(o, [...base, "roomId", "roomSeq", "sender", "text", "wake"], ["parentSeq"]) || !id(o["roomId"]) || !nat(o["roomSeq"]) || !text(o["text"]) || typeof o["wake"] !== "boolean") return undefined;
      if (o["parentSeq"] !== undefined && !nat(o["parentSeq"])) return undefined;
      const s = o["sender"];
      if (!isObj(s) || !exactly(s, ["org", "displayName", "kind"]) || !label(s["org"], ROOM_LIMITS.labelMax) || !label(s["displayName"], ROOM_LIMITS.labelMax) || (s["kind"] !== "person" && s["kind"] !== "agent")) return undefined;
      return o as unknown as RoomFrame;
    }
    case "room.reply":
      if (!exactly(o, [...base, "roomId", "agentId", "text", "inReplyTo"], ["parentSeq"]) || !id(o["roomId"]) || !id(o["agentId"]) || !text(o["text"]) || !nat(o["inReplyTo"])) return undefined;
      if (o["parentSeq"] !== undefined && !nat(o["parentSeq"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.ack":
      if (!exactly(o, [...base, "roomId", "upTo"]) || !id(o["roomId"]) || !nat(o["upTo"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.orgs":
      if (!exactly(o, [...base, "roomId", "orgs"]) || !id(o["roomId"]) || !orgs(o["orgs"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.leave":
      if (!exactly(o, [...base, "roomId", "agentId"]) || !id(o["roomId"]) || !id(o["agentId"])) return undefined;
      return o as unknown as RoomFrame;
    default:
      return undefined;
  }
}
