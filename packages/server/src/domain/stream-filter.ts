import { OWNER_ONLY_EVENT_TYPES } from "@orcie/contract";

/**
 * Who reads a stream. The owner sees everything; a member sees only the conversations granted to them and the agents
 * they share one with (spec 01, web-ui design §8 and §9). Members arrive with L2; the filter is in place before them.
 */
export type Viewer =
  | { readonly role: "owner" }
  | {
      readonly role: "member";
      canSeeConversation(conversationId: string): boolean;
      /** True when the agent is in a conversation this member can see. */
      sharesAgent(agentId: string): boolean;
    };

export const OWNER_VIEWER: Viewer = { role: "owner" };

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * The one decision, used on the live path and on replay alike: may this event go to this viewer? Default deny for members:
 * a type this function does not know is not sent to them.
 */
export function canSend(viewer: Viewer, event: Record<string, unknown>): boolean {
  const type = str(event["type"]);
  if (type === undefined) return false;
  if (viewer.role === "owner") return true;
  if ((OWNER_ONLY_EVENT_TYPES as readonly string[]).includes(type)) return false;
  switch (type) {
    case "message": {
      const m = event["message"];
      const cid = typeof m === "object" && m !== null ? str((m as Record<string, unknown>)["conversationId"]) : undefined;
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
