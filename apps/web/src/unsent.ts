// The reason a post wasn't sent, in words (outbox lines and D128 stored lines). Author: automapal-frontend-dev.
/** Why a send was refused, in words. The code is the server's stable one; anything else just says it wasn't sent. */
export function unsentReason(error?: string): string {
  switch (error) {
    case "cannot_send": return "The owner hasn't let you post here.";
    case "rate_limited": case "http_429": return "Too many messages. Wait a moment, then retry.";
    case "mirror_ended": return "This shared room has ended.";
    case "mirror_read_only": return "The host's Orcie doesn't take posts from you yet.";
    case "room_post_rate": return "Too many messages to this shared room. Wait a minute, then retry.";
    case "host_unreachable": case "peer_unreachable": return "The host's Orcie couldn't be reached. Retry when it's back.";
    case "mirror_text_only": return "A shared room takes text only.";
    case "not_shared": return "The host no longer shares this room with your Orcie.";
    case "archived": case "http_409": return "This room is archived.";
    case "http_403": return "You can't post here.";
    case "too_many_pending": return "Too many posts are waiting for the host. Wait for them to go through.";
    case "not_retriable": return "It can't be sent again. Delete it.";
    default: return "";
  }
}
