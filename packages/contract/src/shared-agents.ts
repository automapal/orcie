// Shared agents (C3, D82; docs/design/c3-shared-agents.md). An owner shares agents with a paired peer; the peer's owner can DM
// them over the peer link. The shared agent runs on its own owner's side (compute, budget, limits, pause) and a peer turn is
// tainted and read-blind (D81). All timing uses the injected clock.
import { isRoomLabel } from "./room-frames.js";

// ---------------------------------------------------------------------------------------------------------------------------
// Owner routes (owner only, CSRF, a session that passed 2FA; writes audited as peer.share / peer.unshare, never with text).
//
// GET    /api/peers/:id/shared-agents              -> OwnSharedAgentsView: this instance's own agents and whether each is shared.
// PUT    /api/peers/:id/shared-agents/:agentId     {budgetPct?: 1..100} -> 200 OwnSharedAgent. Idempotent. 409 peer_not_active.
// DELETE /api/peers/:id/shared-agents/:agentId     -> 204. Running peer turns for that peer and agent are cancelled.
// GET    /api/agents/:id/peer-budget               -> PeerBudgetView. PUT {totalPct: 1..99} -> 200 PeerBudgetView; 400 otherwise. Per agent, never per share.
// GET    /api/peers/:id/agents                     -> SharedAgentsView: what the peer shared WITH US (C4 §8's list).
// POST   /api/peers/:id/agents/:ref/messages       {text} -> 202 {dmId}. 409 peer_not_active | peer_offline, 413, 429.
// GET    /api/peers/:id/agents/:ref/messages       -> RemoteDmView (the asker-side conversation). A reply or refusal arrives as the event `remotedm.updated` (REMOTE_DM_EVENT) on the existing event stream; the page then refetches. No polling.
// GET    /api/agents/:id/peer-conversations        -> PeerConversationsView: the peerdm conversations of one of the owner's agents ("From other orgs"). Messages load through the existing conversation messages route (peerdm is a regular, read-only conversation kind).
// Served only when GET /api/session says features.sharedAgents is true; the page calls none of these routes otherwise.
// ---------------------------------------------------------------------------------------------------------------------------

export const SHARED_AGENT_LIMITS = {
  /** Every shared-agent frame. */
  frameMaxBytes: 32 * 1024,
  /** Text of an `agent.dm`. */
  textMaxBytes: 8 * 1024,
  /** Text of an `agent.reply`: cut at a UTF-8 boundary with REPLY_CUT_MARKER so it always fits frameMaxBytes. */
  replyMaxBytes: 16 * 1024,
  listCacheMs: 30_000,
  /** `agent.dm` frames per minute, all agents of one peer together. */
  dmPerMinutePerPeer: 20,
  /** Refusals to one pairing in a minute that are audited as peer.abuse (Q5: audit only). */
  abuseRefusalsPerMinute: 10,
  concurrentTurnsPerPeerAgent: 1,
  queuedTurnsPerPeerAgent: 3,
  sharesPerPeerMax: 20,
  /** Share of the agent's daily budget that one peer's turns together may use, in percent. Set per share. */
  peerBudgetPctDefault: 25,
  /** Share of the agent's daily budget that all peers' turns together may use, percent; default 50, per agent, 1..99. */
  peerBudgetTotalPctDefault: 50,
  peerBudgetTotalPctMax: 99,
  /** Refusals from one peer in a minute that are audited once as peer.abuse. */
  abusePerMinute: 10,
} as const;

/** The fixed text a peer gets when the agent is paused, over budget or past the peer's budget cap. */
export const PEER_DM_UNAVAILABLE_TEXT = "This agent is unavailable right now.";
export const REPLY_CUT_MARKER = " [cut]";

/** What a peer sees of a shared agent: exactly these keys, nothing else. `ref` is random and never derived from the agent id. */
export interface SharedAgentRef { readonly ref: string; readonly name: string; readonly role: string }
export const SHARED_AGENT_REF_KEYS = ["name", "ref", "role"] as const;
export interface SharedAgentsView { readonly agents: readonly SharedAgentRef[]; readonly stale: boolean }

export interface OwnSharedAgent { readonly agentId: string; readonly name: string; readonly role: string; readonly shared: boolean; readonly budgetPct: number }
/** The one total for an agent: all peers' turns together stay under this share of its daily budget. */
export interface PeerBudgetView { readonly totalPct: number }
export interface OwnSharedAgentsView { readonly agents: readonly OwnSharedAgent[] }

export type SharedAgentRefusal = "not_shared" | "unavailable" | "slow_down" | "too_big" | "bad_frame";

/** Frames between paired instances, next to PeerFrame. Each carries the link's `seq` and `ts`. */
export type SharedAgentFrame =
  | { readonly t: "agents.list" }
  | { readonly t: "agents.listed"; readonly agents: readonly SharedAgentRef[] }
  | { readonly t: "agent.dm"; readonly ref: string; readonly dmId: string; readonly text: string }
  | { readonly t: "agent.reply"; readonly dmId: string; readonly text: string }
  | { readonly t: "agent.refused"; readonly dmId: string; readonly reason: SharedAgentRefusal }
  | { readonly t: "agents.changed" };
export const SHARED_AGENT_FRAME_TYPES = ["agents.list", "agents.listed", "agent.dm", "agent.reply", "agent.refused", "agents.changed"] as const;

/** `sent`: my message, no reply or refusal yet. `answered`: the agent replied. `refused`: see `reason`. Agent messages are `answered`. */
export type RemoteDmState = "sent" | "answered" | "refused";
export interface RemoteDmMessage { readonly dmId: string; readonly from: "me" | "agent"; readonly text: string; readonly at: string; readonly state: RemoteDmState; readonly reason?: SharedAgentRefusal;
  /** On `from: "agent"` rows: the reply came from another Orcie and is stored tainted (C3 §13 test 11, D44.4). */
  readonly tainted?: true }
/** Event on the existing event stream when a reply or refusal for the asker's own message arrives. */
export const REMOTE_DM_EVENT = "remotedm.updated";
export interface RemoteDmUpdated { readonly peerId: string; readonly ref: string; readonly dmId: string }
export interface PeerConversation { readonly conversationId: string; readonly peerId: string; readonly peerName: string; readonly lastAt: string }
export interface PeerConversationsView { readonly conversations: readonly PeerConversation[] }
/** GET /api/session: `features.sharedAgents` is true only when the routes above are served. */
export const SHARED_AGENTS_FEATURE = "sharedAgents";
export interface RemoteDmView { readonly messages: readonly RemoteDmMessage[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isDmId = (s: unknown): s is string => typeof s === "string" && UUID.test(s);

const utf8Len = (s: string) => new TextEncoder().encode(s).length;
/**
 * Cuts `text` to at most SHARED_AGENT_LIMITS.replyMaxBytes of UTF-8, never inside a character, ending with REPLY_CUT_MARKER
 * (which counts inside the cap). Text that already fits is returned unchanged.
 */
export function capReply(text: string, max: number = SHARED_AGENT_LIMITS.replyMaxBytes): string {
  if (utf8Len(text) <= max) return text;
  const room = max - utf8Len(REPLY_CUT_MARKER);
  let out = "", used = 0;
  for (const ch of text) { // iterates code points, so a surrogate pair is never split
    const n = utf8Len(ch);
    if (used + n > room) break;
    out += ch; used += n;
  }
  return out + REPLY_CUT_MARKER;
}

/** A share's ref as it goes over the wire: opaque, URL-safe, 8 to 64 characters. */
export const isSharedAgentRef = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v);
const ROLE_MAX = 60; // PROFILE_LIMITS.role
const REFUSALS: readonly SharedAgentRefusal[] = ["not_shared", "unavailable", "slow_down", "too_big", "bad_frame"];
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\ufeff\u202a-\u202e\u2066-\u2069]/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const exactly = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every((k) => k in o);
const dmText = (v: unknown, maxBytes: number) => typeof v === "string" && v.length >= 1 && utf8Len(v) <= maxBytes && !CONTROL.test(v.replace(/[\n\t]/g, ""));
const role = (v: unknown) => v === "" || (isRoomLabel(v) && (v as string).length <= ROLE_MAX);

/**
 * The strict check of one shared-agent frame as it came off the wire (already JSON-parsed, with the link's `seq` and `ts`): exactly
 * the keys of §4, nothing more, at most SHARED_AGENT_LIMITS.frameMaxBytes. `undefined` for anything else; the caller refuses and audits
 * it. A `dmId` is checked as a UUID here too, so a malformed one is a bad frame.
 */
export function parseSharedAgentFrame(raw: unknown): SharedAgentFrame | undefined {
  if (!isObj(raw) || typeof raw["t"] !== "string" || !(SHARED_AGENT_FRAME_TYPES as readonly string[]).includes(raw["t"])) return undefined;
  if (!(typeof raw["seq"] === "number" && Number.isSafeInteger(raw["seq"]) && raw["seq"] >= 1) || !(typeof raw["ts"] === "number" && Number.isSafeInteger(raw["ts"]) && raw["ts"] >= 0)) return undefined;
  let size: number;
  try { size = utf8Len(JSON.stringify(raw)); } catch { return undefined; }
  if (size > SHARED_AGENT_LIMITS.frameMaxBytes) return undefined;
  const o = raw, base = ["t", "seq", "ts"];
  switch (o["t"]) {
    case "agents.list":
    case "agents.changed":
      return exactly(o, base) ? o as unknown as SharedAgentFrame : undefined;
    case "agents.listed": {
      const a = o["agents"];
      if (!exactly(o, [...base, "agents"]) || !Array.isArray(a) || a.length > SHARED_AGENT_LIMITS.sharesPerPeerMax) return undefined;
      const refs = new Set<string>();
      for (const x of a) {
        if (!isObj(x) || !exactly(x, SHARED_AGENT_REF_KEYS) || !isSharedAgentRef(x["ref"]) || !isRoomLabel(x["name"]) || !role(x["role"]) || refs.has(x["ref"])) return undefined;
        refs.add(x["ref"]);
      }
      return o as unknown as SharedAgentFrame;
    }
    case "agent.dm":
      return exactly(o, [...base, "ref", "dmId", "text"]) && isSharedAgentRef(o["ref"]) && isDmId(o["dmId"]) && dmText(o["text"], SHARED_AGENT_LIMITS.textMaxBytes) ? o as unknown as SharedAgentFrame : undefined;
    case "agent.reply":
      return exactly(o, [...base, "dmId", "text"]) && isDmId(o["dmId"]) && dmText(o["text"], SHARED_AGENT_LIMITS.replyMaxBytes) ? o as unknown as SharedAgentFrame : undefined;
    case "agent.refused":
      return exactly(o, [...base, "dmId", "reason"]) && isDmId(o["dmId"]) && (REFUSALS as readonly unknown[]).includes(o["reason"]) ? o as unknown as SharedAgentFrame : undefined;
    default:
      return undefined;
  }
}
