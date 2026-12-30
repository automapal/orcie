// byo-agents §9.5 [automapal-orcie-be-4]: room policy as data. Set by an owner or co-owner (PATCH /api/rooms/:id {policy}),
// stored with the room. An empty policy ({}) behaves exactly like a room without one.

/** Who may start work for an agent in a room: "anyone" (the default), the owners and co-owners only, or listed people and agents. */
export type RoomAssign = "anyone" | "owners" | { readonly people: readonly string[]; readonly agents: readonly string[] };

export const ROOM_POLICY_LIMITS = { maxRounds: { min: 1, max: 50 }, stallMinutes: { min: 1, max: 120, default: 5 }, assignIds: 50 } as const;

export interface RoomPolicy {
  /**
   * Whose post may start a turn. A post from anyone else is still delivered (as data: a BYO agent's inbox shows it `wakes: false`)
   * and starts no turn. With a list, an owner is allowed only when listed too.
   */
  readonly assign?: RoomAssign;
  /**
   * Where an agent's report_status from work in this room is also posted, as one system line: an agent's DM or a live room the
   * setter can read (checked on save). Null or absent = the report is stored only, as before.
   */
  readonly reportsTo?: string | null;
  /**
   * Agent-only turns in a row (no person posting in between) before the room holds: round N+1 is not started, one system line says
   * the room is waiting for a person, and the next person's post resets the count. 1..50; null or absent = no limit (D146).
   */
  readonly maxRounds?: number | null;
  /** The no-progress guard for open external claims, in minutes, 1..120 (absent = 5). Not applied yet (§9.5 part 2). */
  readonly stallMinutes?: number;
}
