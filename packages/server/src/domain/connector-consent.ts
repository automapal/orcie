// #229 slice 2: per-DM and per-room consent for a connected (commercial) agent. Author: automapal-orcie-be-3.
// Creating the agent asks the owner to confirm that its DM goes to the service; adding it to a room asks the same for that room's
// messages posted from then on. Each confirmation is stored (who, when, which conversation) and audited. Only the owner can give
// one. A turn is sent only for a conversation with consent, and only with messages posted at or after it (no older history).
// The store is a port: an in-memory one here until slice 1's `connectors` tables land.
import type { AuditLog, Clock } from "../ports.js";

export type ConsentKind = "dm" | "room";
export interface ConnectorConsent {
  readonly agentId: string;
  readonly conversationId: string;
  readonly kind: ConsentKind;
  /** The neutral service tag the owner was shown (the consent text names it). */
  readonly service: string;
  /** Who confirmed: always the owner's user id. */
  readonly by: string;
  readonly at: string;
}

export interface ConsentStore {
  get(agentId: string, conversationId: string): ConnectorConsent | undefined;
  put(c: ConnectorConsent): void;
  /** True when there was one. */
  remove(agentId: string, conversationId: string): boolean;
  /** Every consent of an agent (removal of the connector clears them all). */
  forAgent(agentId: string): ConnectorConsent[];
}

export function createMemoryConsentStore(): ConsentStore {
  const m = new Map<string, ConnectorConsent>();
  const k = (a: string, c: string) => `${a}\u0000${c}`;
  return {
    get: (a, c) => m.get(k(a, c)),
    put: (c) => { m.set(k(c.agentId, c.conversationId), c); },
    remove: (a, c) => m.delete(k(a, c)),
    forAgent: (a) => [...m.values()].filter((c) => c.agentId === a),
  };
}

export interface ConsentDeps { readonly store: ConsentStore; readonly audit: AuditLog; readonly clock: Clock }
export interface GrantInput {
  readonly actor: { readonly id: string; readonly role: "owner" | "member" | "viewer" | "agent" };
  readonly agentId: string;
  readonly conversationId: string;
  readonly kind: ConsentKind;
  readonly service: string;
  /** The owner ticked the confirmation; the route passes the body field as is. Anything but `true` is no consent. */
  readonly confirmed: unknown;
}
export type GrantResult = { ok: true; consent: ConnectorConsent } | { ok: false; code: "owner_only" | "consent_required" };

/** Records the owner's confirmation for one conversation. A member, viewer or agent is refused and the refusal audited. */
export function grantConsent(d: ConsentDeps, g: GrantInput): GrantResult {
  const now = d.clock.now();
  if (g.actor.role !== "owner") {
    d.audit.record({ kind: "connector.consent_refused", agentId: g.agentId, conversationId: g.conversationId, detail: `not owner (${g.actor.role})` }, now);
    return { ok: false, code: "owner_only" };
  }
  if (g.confirmed !== true) return { ok: false, code: "consent_required" };
  const prior = d.store.get(g.agentId, g.conversationId);
  if (prior) return { ok: true, consent: prior }; // the first confirmation stands: re-confirming must not move "from then on" later or earlier
  const consent: ConnectorConsent = { agentId: g.agentId, conversationId: g.conversationId, kind: g.kind, service: g.service, by: g.actor.id, at: now.toISOString() };
  d.store.put(consent);
  d.audit.record({ kind: "connector.consent", agentId: g.agentId, conversationId: g.conversationId, detail: `${g.kind} ${g.service} by ${g.actor.id}` }, now);
  return { ok: true, consent };
}

/** The agent left the room (or the connector was removed): the consent goes, so being added again asks again. */
export function revokeConsent(d: ConsentDeps, agentId: string, conversationId: string, why: "removed_from_room" | "connector_removed"): boolean {
  const had = d.store.remove(agentId, conversationId);
  if (had) d.audit.record({ kind: "connector.consent_revoked", agentId, conversationId, detail: why }, d.clock.now());
  return had;
}

export type ConsentGate<M> = { ok: true; messages: M[] } | { ok: false; code: "connector_no_consent" };

/**
 * Before a turn: no consent for this conversation means no call at all (audited, delivery does not advance). With consent, only
 * messages posted at or after it are sent; anything older is dropped even if it is unseen.
 */
export function gateTurn<M extends { readonly createdAt: string }>(d: ConsentDeps, agentId: string, conversationId: string, messages: readonly M[]): ConsentGate<M> {
  const c = d.store.get(agentId, conversationId);
  if (!c) {
    d.audit.record({ kind: "connector.refused", agentId, conversationId, detail: "no consent" }, d.clock.now());
    return { ok: false, code: "connector_no_consent" };
  }
  const since = Date.parse(c.at);
  return { ok: true, messages: messages.filter((m) => Date.parse(m.createdAt) >= since) };
}
