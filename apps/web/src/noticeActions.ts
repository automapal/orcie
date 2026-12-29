import { t } from "./i18n";
// Commander's resume plan, item 3b and item 4 (codes agreed with backend-dev; lead's ruling on guest-tools-refused): a failed
// turn's notice says the real reason (the server's words, owner only) and, for the owner, offers the one thing to do about it.
// Members never get these codes or an agent id (the server rewrites them to agent-unavailable), and the host side of a shared
// room never gets an agent id, so no button points into another Orcie.
export type NoticeAction =
  | { readonly kind: "settings" }
  | { readonly kind: "restart"; readonly agentId: string }
  | { readonly kind: "dm"; readonly agentId: string }
  // byo-agents §9.6 [automapal-orcie-frontend]: another Orcie's agent asks to join; the answer is in the room's members panel.
  | { readonly kind: "members" };

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function noticeAction(m: { noticeCode?: string | undefined; noticeAgentId?: unknown; noticeReason?: string | undefined }, isOwner: boolean): NoticeAction | undefined {
  if (!isOwner) return undefined;
  if (m.noticeReason === "room.external_ask") return { kind: "members" };
  const agentId = typeof m.noticeAgentId === "string" && AGENT_ID.test(m.noticeAgentId) ? m.noticeAgentId : undefined;
  switch (m.noticeCode) {
    case "provider_signed_out": return { kind: "settings" };
    case "agent-container-down": return agentId ? { kind: "restart", agentId } : undefined;
    // The daily limits live in the agent's menu, in its DM header; the agent's DM is where its own refusal sends you too.
    case "budget-stop": case "guest-tools-refused": return agentId ? { kind: "dm", agentId } : undefined;
    default: return undefined; // provider-limit: nothing to change in Orcie; agent-failed: the words say it
  }
}

export function noticeActionLabel(a: NoticeAction, code: string | undefined, name: string | undefined): string {
  const who = name ?? t("notice.theAgent");
  if (a.kind === "settings") return t("notice.action.settings");
  if (a.kind === "members") return t("notice.action.members");
  if (a.kind === "restart") return t("notice.action.restart", { name: who });
  return code === "budget-stop" ? t("notice.action.limits", { name: who }) : t("notice.action.dm", { name: who });
}
