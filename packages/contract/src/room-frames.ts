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
  /** Agent adds and removes per peer per hour. */
  agentChangesPerHour: 30,
  /** Agents added or removed in one `room.agents` frame. */
  agentsPerFrame: 10,
  roomsPerPeer: 50,
  /** `room.reply` frames per peer per minute; the 21st is refused. */
  repliesPerMinute: 20,
  /** D105: `room.post` frames (the guest owner's own posts) per peer per minute, a cap of their own; the 21st is refused. */
  postsPerMinute: 20,
  /** C3 #359: `room.activity` frames per peer per minute; the 61st is refused. */
  activityPerMinute: 60,
  /** C3 #359: a tool label in `room.activity`, in characters (the local activity label's own alphabet). */
  activityToolMax: 40,
  /** C3 #359: a remote agent's live state falls back to idle this long after its last `room.activity`. */
  activityTtlMs: 2 * 60_000,
  /** What the host keeps for a peer that has not acked, and for how long. */
  resendMaxBytes: 5 * 1024 * 1024,
  resendMaxMs: 24 * 60 * 60_000,
  /** An invite that is not answered. */
  inviteTtlMs: 7 * 24 * 60 * 60_000,
  /** Release 2: pending invites and applications from one identifier in a day (the 6th is refused), and pending in total (the 51st). */
  pendingPerIdentifierPerDay: 5,
  pendingTotal: 50,
  /** #484: files named on one `room.msg`. */
  filesPerMsg: 10,
  /** #484: one `room.file_chunk` carries at most this many raw bytes (base64 in the frame, well inside frameMaxBytes). */
  fileChunkBytes: 16 * 1024,
  /** #484: `room.file_get` frames per peer per minute; the 11th is refused with `rate`. */
  fileGetsPerMinute: 10,
  /** #484: a file the host will serve to a guest, in bytes (the same as FILE_LIMITS.maxBytes). */
  fileMaxBytes: 25 * 1024 * 1024,
} as const;

/**
 * #484: a file attached to a post on the host, as the guest is told of it (metadata only). `fileId` is the host's id and is
 * only a handle for `room.file_get`; `name` and `contentType` are cleaned, untrusted display text.
 */
export type RoomFileRef = { readonly fileId: string; readonly name: string; readonly size: number; readonly contentType: string };
/** #484: why the host did not serve a file: not attached to a post of a room shared with this pairing, gone, over the limit, or too many asks. */
export type RoomFileRefusal = "not_found" | "too_large" | "rate";
export const ROOM_FILE_REFUSALS: readonly RoomFileRefusal[] = ["not_found", "too_large", "rate"];

type Base = { readonly seq: number; readonly ts: number };
/** byo-agents §9.6: `external` marks a bring-your-own agent (it runs on its owner's machine), so the host shows it as such in the join request. */
export type RoomAgent = { readonly agentId: string; readonly displayName: string; readonly external?: true };
export type RoomSender = { readonly org: string; readonly displayName: string; readonly kind: "person" | "agent" };
/** #357: one entry of the host's roster of a room: its owner (kind "person") and its agents in the room (kind "agent"). */
export type RoomRosterEntry = { readonly org: string; readonly kind: "person" | "agent"; readonly name: string };
export type RoomActivityState = "working" | "browsing" | "idle";
export const ROOM_ACTIVITY_STATES: readonly RoomActivityState[] = ["working", "browsing", "idle"];

export type RoomFrame =
  | (Base & { readonly t: "room.invite"; readonly roomId: string; readonly roomName: string; readonly orgs: readonly string[] })
  /** Release 2 (joining by identifier): the guest asks to join a room the host told it about (guest -> host). */
  | (Base & { readonly t: "room.apply"; readonly roomId: string })
  /** Release 2: the answer to an invite or an application, either way: the owner accepted or declined. */
  | (Base & { readonly t: "room.answer"; readonly roomId: string; readonly accept: boolean; /** byo-agents §9.6: host -> guest, the answer to one bring-your-own agent's ask to join (absent: the answer to an invite or application). */ readonly agentId?: string })
  | (Base & { readonly t: "room.agents"; readonly roomId: string; readonly add?: readonly RoomAgent[]; readonly remove?: readonly string[] })
  | (Base & { readonly t: "room.msg"; readonly roomId: string; readonly roomSeq: number; readonly sender: RoomSender; readonly text: string; readonly parentSeq?: number; readonly wake: readonly string[]; /** byo-agents §9.6: loop guard, 0 for a person's post, the triggering message's hop + 1 for an agent's reply (0..255). */ readonly hop?: number; /** #484: the files attached to the post (metadata; fetch with room.file_get). */ readonly files?: readonly RoomFileRef[] })
  /** #484: the guest asks for one file named on a post it was sent (guest -> host). */
  | (Base & { readonly t: "room.file_get"; readonly roomId: string; readonly fileId: string })
  /**
   * #484: the host's answer to one `room.file_get` (host -> guest): `ok` with the exact byte `size` and the `chunks` that follow
   * as `room.file_chunk`, or a refusal. The guest checks the bytes it got against `size` and drops them if they differ.
   */
  | (Base & { readonly t: "room.file"; readonly roomId: string; readonly fileId: string; readonly result: "ok" | RoomFileRefusal; readonly size?: number; readonly chunks?: number })
  /** #484: chunk `n` (from 0) of a served file, base64 (host -> guest). */
  | (Base & { readonly t: "room.file_chunk"; readonly roomId: string; readonly fileId: string; readonly n: number; readonly data: string })
  | (Base & { readonly t: "room.reply"; readonly roomId: string; readonly agentId: string; readonly text: string; readonly inReplyTo: number; readonly parentSeq?: number })
  /** D105: the guest owner's own message in a room the host shares with it (guest -> host); `postId` is the guest's, for the answer. */
  | (Base & { readonly t: "room.post"; readonly roomId: string; readonly postId: string; readonly text: string; readonly parentSeq?: number; /** #358: the guest owner's name: their D105 shared-room name when set, otherwise their own Orcie name; the host falls back to "Owner" only when the install has no name at all. */ readonly name?: string })
  /** D105: the host's answer to one `room.post` (host -> guest): stored, or refused with the reason. */
  | (Base & { readonly t: "room.post_result"; readonly roomId: string; readonly postId: string; readonly result: RoomPostResult })
  | (Base & { readonly t: "room.ack"; readonly roomId: string; readonly upTo: number })
  /** Guest -> host: the guest's turn limit for this room was reached, so some host messages did not wake its agents. A notice only; the host sends nothing back. */
  | (Base & { readonly t: "room.slow"; readonly roomId: string })
  | (Base & { readonly t: "room.orgs"; readonly roomId: string; readonly orgs: readonly string[] })
  /** #357: the host's roster of the room (host -> guest): its owner and its agents, so the guest can list and @-mention them. */
  | (Base & { readonly t: "room.roster"; readonly roomId: string; readonly roster: readonly RoomRosterEntry[] })
  | (Base & { readonly t: "room.leave"; readonly roomId: string; readonly agentId?: string; /** host -> guest: the host archived the room (the whole room ended, not just this org removed) */ readonly ended?: true })
  /**
   * C3 #359: an agent's live status in a shared room, both directions. Never its work: a state and at most a tool label.
   * `displayName` is the agent's own display name (from its side's records), so the guest can name a host agent it otherwise
   * only knows by id; it is display text only and never authorises anything.
   */
  | (Base & { readonly t: "room.activity"; readonly roomId: string; readonly agentId: string; readonly state: RoomActivityState; readonly tool?: string; readonly displayName?: string });

export type RoomPostResult = "accepted" | "room_post_rate" | "not_shared";
export const ROOM_POST_RESULTS: readonly RoomPostResult[] = ["accepted", "room_post_rate", "not_shared"];
export type RoomFrameType = RoomFrame["t"];
export const ROOM_FRAME_TYPES: readonly RoomFrameType[] = ["room.invite", "room.apply", "room.answer", "room.agents", "room.msg", "room.reply", "room.post", "room.post_result", "room.ack", "room.slow", "room.orgs", "room.roster", "room.leave", "room.activity", "room.file_get", "room.file", "room.file_chunk"];
export const isRoomFrameType = (t: unknown): t is RoomFrameType => typeof t === "string" && (ROOM_FRAME_TYPES as readonly string[]).includes(t);

const ID = /^[A-Za-z0-9_-]+$/;
/** #359: the activity row's tool label: letters, digits, `_`, `.`, `-`, at most 40 characters; never arguments or text. */
const TOOL_LABEL = /^[A-Za-z0-9_.-]{1,40}$/;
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
/** #484: the files of one post: a few, each a handle, a cleaned name, an exact size within the limit and a plain content type. */
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}$/;
const fileRefs = (v: unknown): v is RoomFileRef[] => Array.isArray(v) && v.length >= 1 && v.length <= ROOM_LIMITS.filesPerMsg && v.every((f) =>
  isObj(f) && exactly(f, ["fileId", "name", "size", "contentType"]) && id(f["fileId"]) && label(f["name"], 120) && typeof f["size"] === "number" && Number.isSafeInteger(f["size"]) && f["size"] >= 0 && f["size"] <= ROOM_LIMITS.fileMaxBytes && typeof f["contentType"] === "string" && CONTENT_TYPE.test(f["contentType"]))
  && new Set(v.map((f) => (f as RoomFileRef).fileId)).size === v.length;
/** A display name or org label as the strict parse takes it (D105: also the owner's "Your name in shared rooms"). */
export const isRoomLabel = (v: unknown): v is string => label(v, ROOM_LIMITS.labelMax);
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
      if (!exactly(o, [...base, "roomId", "roomName", "orgs"]) || !id(o["roomId"]) || !label(o["roomName"], ROOM_LIMITS.nameMax) || !orgs(o["orgs"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.apply":
      if (!exactly(o, [...base, "roomId"]) || !id(o["roomId"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.answer":
      if (!exactly(o, [...base, "roomId", "accept"], ["agentId"]) || !id(o["roomId"]) || typeof o["accept"] !== "boolean" || (o["agentId"] !== undefined && !id(o["agentId"]))) return undefined;
      return o as unknown as RoomFrame;
    case "room.agents": {
      if (!exactly(o, [...base, "roomId"], ["add", "remove"]) || !id(o["roomId"])) return undefined;
      const add = o["add"], rem = o["remove"];
      if (add === undefined && rem === undefined) return undefined;
      if (add !== undefined) {
        if (!Array.isArray(add) || add.length < 1 || add.length > ROOM_LIMITS.agentsPerFrame) return undefined;
        const seen = new Set<string>();
        for (const a of add) {
          if (!isObj(a) || !exactly(a, ["agentId", "displayName"], ["external"]) || (a["external"] !== undefined && a["external"] !== true) || !id(a["agentId"]) || !label(a["displayName"], ROOM_LIMITS.labelMax) || seen.has(a["agentId"])) return undefined;
          seen.add(a["agentId"]);
        }
      }
      if (rem !== undefined && (!Array.isArray(rem) || rem.length < 1 || rem.length > ROOM_LIMITS.agentsPerFrame || !rem.every(id) || new Set(rem).size !== rem.length)) return undefined;
      return o as unknown as RoomFrame;
    }
    case "room.msg": {
      if (!exactly(o, [...base, "roomId", "roomSeq", "sender", "text", "wake"], ["parentSeq", "files", "hop"]) || !id(o["roomId"]) || !nat(o["roomSeq"]) || !text(o["text"])) return undefined;
      if (o["hop"] !== undefined && !(typeof o["hop"] === "number" && Number.isInteger(o["hop"]) && o["hop"] >= 0 && o["hop"] <= 255)) return undefined;
      const wake = o["wake"];
      if (!Array.isArray(wake) || wake.length > ROOM_LIMITS.remoteAgentsPerRoom || !wake.every(id) || new Set(wake).size !== wake.length) return undefined;
      if (o["parentSeq"] !== undefined && !nat(o["parentSeq"])) return undefined;
      if (o["files"] !== undefined && !fileRefs(o["files"])) return undefined;
      const s = o["sender"];
      if (!isObj(s) || !exactly(s, ["org", "displayName", "kind"]) || !label(s["org"], ROOM_LIMITS.labelMax) || !label(s["displayName"], ROOM_LIMITS.labelMax) || (s["kind"] !== "person" && s["kind"] !== "agent")) return undefined;
      return o as unknown as RoomFrame;
    }
    case "room.reply":
      if (!exactly(o, [...base, "roomId", "agentId", "text", "inReplyTo"], ["parentSeq"]) || !id(o["roomId"]) || !id(o["agentId"]) || !text(o["text"]) || !nat(o["inReplyTo"])) return undefined;
      if (o["parentSeq"] !== undefined && !nat(o["parentSeq"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.post":
      if (!exactly(o, [...base, "roomId", "postId", "text"], ["parentSeq", "name"]) || !id(o["roomId"]) || !id(o["postId"]) || !text(o["text"])) return undefined;
      if (o["name"] !== undefined && !label(o["name"], ROOM_LIMITS.labelMax)) return undefined;
      if (o["parentSeq"] !== undefined && !nat(o["parentSeq"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.post_result":
      if (!exactly(o, [...base, "roomId", "postId", "result"]) || !id(o["roomId"]) || !id(o["postId"]) || !(ROOM_POST_RESULTS as readonly unknown[]).includes(o["result"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.ack":
      if (!exactly(o, [...base, "roomId", "upTo"]) || !id(o["roomId"]) || !nat(o["upTo"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.slow":
      if (!exactly(o, [...base, "roomId"]) || !id(o["roomId"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.orgs":
      if (!exactly(o, [...base, "roomId", "orgs"]) || !id(o["roomId"]) || !orgs(o["orgs"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.roster": {
      if (!exactly(o, [...base, "roomId", "roster"]) || !id(o["roomId"]) || !Array.isArray(o["roster"])) return undefined;
      const roster = o["roster"];
      // Bounded: at most orgsMax orgs, and per org at most one owner (kind "person") plus agentsPerFrame agents.
      if (roster.length > ROOM_LIMITS.orgsMax * (ROOM_LIMITS.agentsPerFrame + 1)) return undefined;
      const seenOrgs = new Set<string>(), agents = new Map<string, number>(), persons = new Set<string>();
      for (const e of roster) {
        if (!isObj(e) || !exactly(e, ["org", "kind", "name"])) return undefined;
        const org = e["org"], kind = e["kind"], name = e["name"];
        if (!isRoomLabel(org) || !isRoomLabel(name) || (kind !== "person" && kind !== "agent")) return undefined;
        const k = labelKey(org);
        seenOrgs.add(k);
        if (seenOrgs.size > ROOM_LIMITS.orgsMax) return undefined;
        if (kind === "person") {
          if (persons.has(k)) return undefined;
          persons.add(k);
        } else {
          const n = (agents.get(k) ?? 0) + 1;
          if (n > ROOM_LIMITS.agentsPerFrame) return undefined;
          agents.set(k, n);
        }
      }
      return o as unknown as RoomFrame;
    }
    case "room.file_get":
      if (!exactly(o, [...base, "roomId", "fileId"]) || !id(o["roomId"]) || !id(o["fileId"])) return undefined;
      return o as unknown as RoomFrame;
    case "room.file": {
      if (!exactly(o, [...base, "roomId", "fileId", "result"], ["size", "chunks"]) || !id(o["roomId"]) || !id(o["fileId"])) return undefined;
      if (o["result"] === "ok") {
        const size = o["size"], chunks = o["chunks"];
        if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > ROOM_LIMITS.fileMaxBytes) return undefined;
        if (typeof chunks !== "number" || !Number.isSafeInteger(chunks) || chunks !== Math.ceil(size / ROOM_LIMITS.fileChunkBytes)) return undefined;
        return o as unknown as RoomFrame;
      }
      if (!(ROOM_FILE_REFUSALS as readonly unknown[]).includes(o["result"]) || o["size"] !== undefined || o["chunks"] !== undefined) return undefined;
      return o as unknown as RoomFrame;
    }
    case "room.file_chunk":
      if (!exactly(o, [...base, "roomId", "fileId", "n", "data"]) || !id(o["roomId"]) || !id(o["fileId"]) || typeof o["n"] !== "number" || !Number.isSafeInteger(o["n"]) || o["n"] < 0) return undefined;
      if (typeof o["data"] !== "string" || o["data"].length > Math.ceil(ROOM_LIMITS.fileChunkBytes / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(o["data"]) || o["data"].length % 4 !== 0) return undefined;
      return o as unknown as RoomFrame;
    case "room.leave":
      if (!exactly(o, [...base, "roomId"], ["agentId", "ended"]) || !id(o["roomId"]) || (o["agentId"] !== undefined && !id(o["agentId"])) || (o["ended"] !== undefined && (o["ended"] !== true || o["agentId"] !== undefined))) return undefined;
      return o as unknown as RoomFrame;
    case "room.activity":
      if (!exactly(o, [...base, "roomId", "agentId", "state"], ["tool", "displayName"]) || !id(o["roomId"]) || !id(o["agentId"]) || !(ROOM_ACTIVITY_STATES as readonly string[]).includes(o["state"] as string)) return undefined;
      if (o["tool"] !== undefined && (typeof o["tool"] !== "string" || o["tool"].length > ROOM_LIMITS.activityToolMax || !TOOL_LABEL.test(o["tool"]) || o["state"] === "idle")) return undefined;
      if (o["displayName"] !== undefined && !label(o["displayName"], ROOM_LIMITS.labelMax)) return undefined;
      return o as unknown as RoomFrame;
    default:
      return undefined;
  }
}
