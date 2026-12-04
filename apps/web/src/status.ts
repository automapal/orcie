import type { AgentStatus, ConversationView } from "./contract";

// One status per agent, the same everywhere (design §5). "browsing" is a kind of working.
export type UiStatus = "idle" | "working" | "queued" | "stopped" | "unhealthy";

export function uiStatus(s: AgentStatus | string | undefined): UiStatus {
  switch (s) {
    case "idle": return "idle";
    case "working": case "browsing": return "working";
    case "queued": return "queued";
    case "stopped": return "stopped";
    default: return "unhealthy";
  }
}

export function footerStatus(agents: readonly { status: AgentStatus | string }[], live: boolean): string {
  if (!live) return "Reconnecting…";
  if (agents.length === 0) return "No agents yet";
  const working = agents.filter((a) => uiStatus(a.status) === "working").length;
  const n = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`;
  return working > 0 ? `${n} · ${working} working` : `${n} · all idle`;
}

export function pageTitle(unread: number, open: Pick<ConversationView, "kind" | "title"> | undefined): string {
  const name = open ? (open.kind === "room" ? `#${open.title}` : open.title) : undefined;
  const parts = [name, "Orcie"].filter(Boolean).join(" · ");
  return unread > 0 ? `(${unread}) ${parts}` : parts;
}
