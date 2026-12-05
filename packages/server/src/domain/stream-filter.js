import { noticeVisibleToMembers, OWNER_ONLY_EVENT_TYPES } from "@orcie/contract";
export const OWNER_VIEWER = { role: "owner" };
/**
 * A message as this viewer may see it: `tainted` is for the owner only (MessageView, spec 04 section 5), and an owner-only
 * notice code becomes `agent-unavailable` (events.ts, noticeVisibleToMembers).
 */
export function messageForViewer(viewer, m) {
    if (viewer.role === "owner")
        return m;
    const { tainted: _drop, ...rest } = m;
    return (rest.noticeCode !== undefined && !noticeVisibleToMembers(rest.noticeCode) ? { ...rest, noticeCode: "agent-unavailable" } : rest);
}
/** The event as written to this viewer's stream, or undefined when canSend refuses it. */
export function eventForViewer(viewer, event) {
    if (!canSend(viewer, event))
        return undefined;
    if (viewer.role === "owner" || event["type"] !== "message")
        return event;
    const m = event["message"];
    return typeof m === "object" && m !== null ? { ...event, message: messageForViewer(viewer, m) } : event;
}
const str = (v) => (typeof v === "string" ? v : undefined);
/**
 * The one decision, used on the live path and on replay alike: may this event go to this viewer? Default deny for members:
 * a type this function does not know is not sent to them.
 */
export function canSend(viewer, event) {
    const type = str(event["type"]);
    if (type === undefined)
        return false;
    if (viewer.role === "owner")
        return true;
    if (OWNER_ONLY_EVENT_TYPES.includes(type))
        return false;
    switch (type) {
        case "message": {
            const m = event["message"];
            const cid = typeof m === "object" && m !== null ? str(m["conversationId"]) : undefined;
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
            if (aid === undefined || !viewer.sharesAgent(aid))
                return false;
            // A conversation they cannot see must not be named. Until members get their own trimmed copy, any such id withholds the event.
            const cid = event["conversationId"];
            if (cid !== undefined && (typeof cid !== "string" || !viewer.canSeeConversation(cid)))
                return false;
            const where = event["workingIn"];
            if (where === undefined)
                return true;
            return Array.isArray(where) && where.every((c) => typeof c === "string" && viewer.canSeeConversation(c));
        }
        case "session-revoked":
        case "resync":
            return true; // only ever written to the stream it concerns
        default:
            return false;
    }
}
