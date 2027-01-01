import { t } from "./i18n";
// The reason a post wasn't sent, in words (outbox lines and D128 stored lines). Author: automapal-frontend-dev.
/** Why a send was refused, in words. The code is the server's stable one; anything else just says it wasn't sent. */
// GOAL #1659 [automapal-orcie-be]: a member DM refused because the agent is shared with rooms only, or not (any longer)
// shared with them, says so; `agent` is the DM's agent name when the caller knows it.
export function unsentReason(error?: string, agent?: string): string {
  switch (error) {
    case "agent_rooms_only": return agent ? t("sharing.roomsOnly", { agent }) : t("unsent.agent_rooms_only");
    case "agent_not_shared": return agent ? t("sharing.revoked", { agent }) : t("unsent.agent_not_shared");
    case "cannot_send": return t("unsent.cannot_send");
    case "rate_limited": case "http_429": return t("unsent.rate_limited");
    case "mirror_ended": return t("unsent.mirror_ended");
    case "mirror_read_only": return t("unsent.mirror_read_only");
    case "room_post_rate": return t("unsent.room_post_rate");
    case "host_unreachable": case "peer_unreachable": return t("unsent.host_unreachable");
    case "mirror_text_only": return t("unsent.mirror_text_only");
    case "not_shared": return t("unsent.not_shared");
    case "archived": case "http_409": return t("unsent.archived");
    case "http_403": return t("unsent.http_403");
    case "too_many_pending": return t("unsent.too_many_pending");
    case "not_retriable": return t("unsent.not_retriable");
    default: return "";
  }
}
