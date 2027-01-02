import { noticeVisibleToMembers, deliveryVisible, OWNER_ONLY_EVENT_TYPES, type DeliveryFailure, type MessageDelivery, type NoticeCode, type SenderCode } from "@orcie/contract";

/**
 * Who reads a stream. The owner sees everything; a member sees only the conversations granted to them and the agents
 * they share one with (spec 01, web-ui design §8 and §9). Members arrive with L2; the filter is in place before them.
 */
export type Viewer =
  | { readonly role: "owner"; /** #1444: whose stream this is; a "notify" event goes only to that person. */ readonly personId?: string; /** D115: another owner's direct message is not this owner's to see. */ hides?(conversationId: string): boolean; /** D153: a scoped owner's in-scope agents; when set, only conversation-bound events pass. */ scope?(agentId: string): boolean; /** D115: an owner line shows the owner's current name, looked up from senderId. */ named?(m: { senderId: string; senderRole: string; senderName: string }): string | { readonly name: string; readonly code: SenderCode } }
  | {
      readonly role: "member";
      /** #1444: whose stream this is; a "notify" event goes only to that person. */
      readonly personId?: string;
      named?(m: { senderId: string; senderRole: string; senderName: string }): string | { readonly name: string; readonly code: SenderCode };
      /** #1633: the role this person holds now, read fresh per event; a "perms.changed" event goes only to that role's streams. */
      roleNow?(): string | undefined;
      /** #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): the role's name now, a custom role's own (roleNow stays the base). */
      roleNameNow?(): string | undefined;
      canSeeConversation(conversationId: string): boolean;
      /** True when the agent is in a conversation this member can see. */
      sharesAgent(agentId: string): boolean;
    };

export const OWNER_VIEWER: Viewer = { role: "owner" };

/**
 * A message as this viewer may see it: `tainted` is for the owner only (MessageView, spec 04 section 5), and an owner-only
 * notice code becomes `agent-unavailable` (events.ts, noticeVisibleToMembers), and a notice's agent id is dropped.
 */
export function messageForViewer<M extends { readonly senderName?: string; readonly tainted?: boolean; readonly delivery?: MessageDelivery; readonly deliveryFailure?: DeliveryFailure; readonly noticeCode?: NoticeCode; readonly noticeAgentId?: string }>(viewer: Viewer, m: M): M {
  const nm = viewer.named && typeof (m as any).senderRole === "string" ? viewer.named(m as any) : undefined;
  // Q202 [automapal-orcie-fe-2]: a removed person's line carries the code the client translates, with the English beside it.
  if (typeof nm === "object") m = { ...m, senderName: nm.name, senderCode: nm.code };
  else if (nm !== undefined && nm !== (m as any).senderName) m = { ...m, senderName: nm };
  if (viewer.role === "owner") return m;
  const { tainted: _drop, noticeAgentId: _agent, delivery: _d, deliveryFailure: _df, ...rest } = m as M & { delivery?: unknown; deliveryFailure?: unknown };
  return (rest.noticeCode !== undefined && !noticeVisibleToMembers(rest.noticeCode) ? { ...rest, noticeCode: "agent-unavailable" } : rest) as M;
}

/** The event as written to this viewer's stream, or undefined when canSend refuses it. */
export function eventForViewer(viewer: Viewer, event: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!canSend(viewer, event)) return undefined;
  if (viewer.role === "owner") {
    const om = event["message"];
    return event["type"] === "message" && viewer.named && typeof om === "object" && om !== null ? { ...event, message: messageForViewer(viewer, om as { senderName?: string }) } : event; // D115: old owner lines show the current name here too
  }
  // `unread` is the owner's own read state: a member's copy of a conversation event carries 0, as their lists and rooms do.
  if (event["type"] === "conversation") return "unread" in event ? { ...event, unread: 0 } : event;
  if (event["type"] !== "message") return event;
  const m = event["message"];
  return typeof m === "object" && m !== null ? { ...event, message: messageForViewer(viewer, m as { tainted?: boolean; noticeCode?: NoticeCode; noticeAgentId?: string }) } : event;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Every conversation id an event names (message, conversation, typing, agent events and where an agent works). */
function eventConversations(event: Record<string, unknown>): string[] {
  const out: string[] = [];
  const m = event["message"];
  if (typeof m === "object" && m !== null) { const c = str((m as Record<string, unknown>)["conversationId"]); if (c) out.push(c); }
  const c = str(event["conversationId"]); if (c) out.push(c);
  const w = event["workingIn"]; if (Array.isArray(w)) for (const x of w) if (typeof x === "string") out.push(x);
  return out;
}

/**
 * The one decision, used on the live path and on replay alike: may this event go to this viewer? Default deny for members:
 * a type this function does not know is not sent to them.
 */
export function canSend(viewer: Viewer, event: Record<string, unknown>): boolean {
  const type = str(event["type"]);
  if (type === undefined) return false;
  // #1444: the in-app channel's notice is one person's own, owner or member, scoped or not
  if (type === "notify") return viewer.personId !== undefined && event["personId"] === viewer.personId;
  // #1669 [automapal-orcie-be]: a to-do queue is its recipient's own, as notify
  if (type === "todos.changed") return viewer.personId !== undefined && event["personId"] === viewer.personId;
  // #1633: a role's new keys go to the people who hold that role, never to an owner (whose keys are fixed)
  // #1672 slice 3 [automapal-orcie-be-3] (d1672 §8): a policy change goes to owners and to the person or role it names
  if (type === "policy.changed") {
    if (viewer.role === "owner") return true;
    const pid = str(event["personId"]), role = str(event["role"]);
    if (pid !== undefined) return pid === viewer.personId;
    if (role !== undefined) { const now = viewer.roleNameNow?.() ?? viewer.roleNow?.(); return now !== undefined && now === role; }
    return false;
  }
  if (type === "perms.changed") return viewer.role === "member" && viewer.roleNow !== undefined && str(event["role"]) !== undefined && viewer.roleNow() === event["role"];
  if (viewer.role === "owner") {
    if (viewer.hides && eventConversations(event).some((c) => viewer.hides!(c))) return false;
    if (!viewer.scope) return true;
    // D153: a scoped owner gets only what the in-scope set covers; any other owner event (settings, people, usage, requests) is withheld
    switch (type) {
      case "message":
      case "conversation":
        return eventConversations(event).length > 0;
      case "typing":
      case "agent": {
        const aid = str(event["agentId"]);
        return aid !== undefined && viewer.scope(aid);
      }
      case "session-revoked":
      case "resync":
        return true;
      default:
        return false;
    }
  }
  if ((OWNER_ONLY_EVENT_TYPES as readonly string[]).includes(type)) return false;
  switch (type) {
    case "message": {
      const m = event["message"];
      const cid = typeof m === "object" && m !== null ? str((m as Record<string, unknown>)["conversationId"]) : undefined;
      // D128: the guest owner's post that is still pending, or failed, is the owner's alone until the host has stored it.
      const dl = typeof m === "object" && m !== null ? (m as Record<string, unknown>)["delivery"] : undefined;
      if (dl !== undefined && !deliveryVisible(dl as MessageDelivery, "other")) return false;
      return cid !== undefined && viewer.canSeeConversation(cid);
    }
    case "conversation": {
      const cid = str(event["conversationId"]);
      return cid !== undefined && viewer.canSeeConversation(cid);
    }
    case "typing": {
      const cid = str(event["conversationId"]), aid = str(event["agentId"]);
      return cid !== undefined && aid !== undefined && viewer.canSeeConversation(cid) && viewer.sharesAgent(aid);
    }
    case "agent": {
      const aid = str(event["agentId"]);
      if (aid === undefined || !viewer.sharesAgent(aid)) return false;
      // A conversation they cannot see must not be named. Until members get their own trimmed copy, any such id withholds the event.
      const cid = event["conversationId"];
      if (cid !== undefined && (typeof cid !== "string" || !viewer.canSeeConversation(cid))) return false;
      const where = event["workingIn"];
      if (where === undefined) return true;
      return Array.isArray(where) && where.every((c) => typeof c === "string" && viewer.canSeeConversation(c));
    }
    case "session-revoked":
    case "resync":
      return true; // only ever written to the stream it concerns
    default:
      return false;
  }
}
