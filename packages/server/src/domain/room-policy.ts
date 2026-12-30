// byo-agents §9.5 [automapal-orcie-be-4]: room policy as data. The parser for PATCH /api/rooms/:id {policy}, and the two rules the
// router and the BYO inbox apply: whose post may start a turn (assign) and when an agent-only run holds (maxRounds).
import { ROOM_POLICY_LIMITS, isValidId, type RoomPolicy } from "@orcie/contract";
import type { Parsed } from "./messages.js";

const intIn = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const idList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= ROOM_POLICY_LIMITS.assignIds && v.every(isValidId);

/** A closed RoomPolicy: unknown keys, wrong types and out-of-range numbers are refused. The stored value keeps only the keys given. */
export function parseRoomPolicy(raw: unknown): Parsed<RoomPolicy> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "policy must be an object" };
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["assign", "reportsTo", "maxRounds", "stallMinutes"].includes(k)) return { ok: false, error: `unknown policy field: ${k}` };
  const out: { -readonly [K in keyof RoomPolicy]: RoomPolicy[K] } = {};
  if (o["assign"] !== undefined) {
    const a = o["assign"];
    if (a === "anyone" || a === "owners") out.assign = a;
    else if (typeof a === "object" && a !== null && !Array.isArray(a)) {
      const ks = Object.keys(a), r = a as Record<string, unknown>;
      if (ks.length !== 2 || !ks.includes("people") || !ks.includes("agents") || !idList(r["people"]) || !idList(r["agents"])) return { ok: false, error: `assign must be "anyone", "owners" or {people, agents} with at most ${ROOM_POLICY_LIMITS.assignIds} ids each` };
      out.assign = { people: [...new Set(r["people"] as string[])], agents: [...new Set(r["agents"] as string[])] };
    } else return { ok: false, error: 'assign must be "anyone", "owners" or {people, agents}' };
  }
  if (o["reportsTo"] !== undefined) {
    if (o["reportsTo"] !== null && !isValidId(o["reportsTo"])) return { ok: false, error: "reportsTo must be a conversation id or null" };
    out.reportsTo = o["reportsTo"] as string | null;
  }
  if (o["maxRounds"] !== undefined) {
    const { min, max } = ROOM_POLICY_LIMITS.maxRounds;
    if (o["maxRounds"] !== null && !intIn(o["maxRounds"], min, max)) return { ok: false, error: `maxRounds must be ${min} to ${max}, or null` };
    out.maxRounds = o["maxRounds"] as number | null;
  }
  if (o["stallMinutes"] !== undefined) {
    const { min, max } = ROOM_POLICY_LIMITS.stallMinutes;
    if (!intIn(o["stallMinutes"], min, max)) return { ok: false, error: `stallMinutes must be ${min} to ${max}` };
    out.stallMinutes = o["stallMinutes"] as number;
  }
  return { ok: true, value: out };
}

/** Whether a post by this sender may start a turn under the room's `assign`. Absent or "anyone": everyone, as before §9.5. */
export function assignAllows(policy: RoomPolicy | undefined, sender: { id: string; role: "owner" | "member" | "agent" | "system" | "guest" }): boolean {
  const a = policy?.assign;
  if (a === undefined || a === "anyone") return true;
  if (a === "owners") return sender.role === "owner"; // co-owners post as "owner" too (D115)
  if (sender.role === "agent") return a.agents.includes(sender.id);
  return (sender.role === "owner" || sender.role === "member") && a.people.includes(sender.id);
}

/** The text of the hold line starts with this, so a run is held with one line only. */
export const HELD_PREFIX = "The room is waiting for a person:";
export const heldText = (count: number) => `${HELD_PREFIX} agents took ${count} turns in a row without one. The next person's post resumes it.`;

/** byo-agents §9.5 assigner wake [automapal-orcie-be-4]: the line posted once when the worker replies stop waking their assigner. */
export const ASSIGNER_CAPPED_PREFIX = "Waiting for a person:";
export const assignerCappedText = (count: number) => `${ASSIGNER_CAPPED_PREFIX} ${count} replies in a row woke the agent that asked for them. The next replies do not wake it until a person posts.`;

/** How many messages back the router reads to count a run: enough for maxRounds agent posts with system lines between them. */
export const runWindow = (maxRounds: number) => maxRounds * 2 + 10;

/**
 * The agent-only run at the end of `ms` (oldest first, ending with the message being routed): agent posts since the last person's
 * post (system lines skipped), and whether a hold line was already posted in it.
 */
export function agentOnlyRun(ms: ReadonlyArray<{ senderRole: string; text: string }>): { count: number; held: boolean } {
  let count = 0, held = false;
  for (let i = ms.length - 1; i >= 0; i--) {
    const m = ms[i]!;
    if (m.senderRole === "agent") { count++; continue; }
    if (m.senderRole === "system") { if (m.text.startsWith(HELD_PREFIX)) held = true; continue; }
    break;
  }
  return { count, held };
}

/** Whether this many agent-only posts in a row hold the room (round maxRounds+1 is not started). Null or absent: never. */
export const holds = (policy: RoomPolicy | undefined, count: number) => typeof policy?.maxRounds === "number" && count >= policy.maxRounds;

/** The policy as stored and shown: {} when nothing is set. */
export const isEmptyPolicy = (p: RoomPolicy | undefined) => p === undefined || Object.keys(p).length === 0;

/** The stored column (JSON, NULL = {}) read back, re-checked: anything that no longer parses reads as no policy. */
export function policyOf(json: string | null | undefined): RoomPolicy {
  if (!json) return {};
  try { const p = parseRoomPolicy(JSON.parse(json)); return p.ok ? p.value : {}; } catch { return {}; }
}
