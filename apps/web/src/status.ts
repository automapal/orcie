import { t } from "./i18n";
import { activityToolName } from "./activityText";
import type { AgentStatus, ConversationView } from "./contract";

// One status per agent, the same everywhere (design §5). "browsing" is a kind of working with its own dot and words (D62:
// every agent has a browser, so the owner should see when one is out on the web): everything that asks "is it working?"
// uses `isBusy`, which counts both.
// "starting" (#179): the install is building its agent images after an update; the agent answers once they are ready.
export type UiStatus = "idle" | "working" | "browsing" | "queued" | "stopped" | "unhealthy" | "starting";

export function isBusy(s: UiStatus | undefined): boolean { return s === "working" || s === "browsing"; }

export function uiStatus(s: AgentStatus | string | undefined): UiStatus {
  switch (s) {
    case "idle": return "idle";
    case "working": return "working";
    case "browsing": return "browsing";
    case "queued": return "queued";
    case "stopped": return "stopped";
    case "starting": return "starting";
    default: return "unhealthy";
  }
}

/**
 * C3 #359: what an agent of another Orcie is doing in a shared room, from its state and optional tool label (the label only,
 * never arguments or output). Empty when idle or absent; the tool label is shown by its display name (activityToolName).
 */
export function remoteActivityText(state: string | undefined, tool?: string): string {
  const s = uiStatus(state ?? "idle");
  if (s !== "working" && s !== "browsing") return "";
  return tool ? activityToolName(tool) : t(s === "browsing" ? "header.browsing" : "header.working");
}

export function footerStatus(agents: readonly { status: AgentStatus | string }[], live: boolean): string {
  if (!live) return t("side.reconnecting");
  if (agents.length === 0) return t("header.noAgents");
  const working = agents.filter((a) => uiStatus(a.status) === "working").length;
  const browsing = agents.filter((a) => uiStatus(a.status) === "browsing").length;
  const n = t("common.agents", { count: agents.length });
  const busy = [working > 0 ? t("status.nWorking", { count: working }) : "", browsing > 0 ? t("status.nBrowsing", { count: browsing }) : ""].filter(Boolean).join(t("status.listSep"));
  return busy ? `${n} · ${busy}` : `${n} · ${t("status.allIdle")}`;
}

export function pageTitle(unread: number, open: Pick<ConversationView, "kind" | "title"> | undefined): string {
  const name = open ? (open.kind === "room" ? `#${open.title}` : open.title) : undefined;
  const parts = [name, "Orcie"].filter(Boolean).join(" · ");
  return unread > 0 ? `(${unread}) ${parts}` : parts;
}

// Agents working in a conversation according to their status, not typing (typing is not replayed,
// so after a reload status is all we have). `workingIn`, when the server sends it, says where; an
// agent without it is placed in its own DM.
export interface StatusAgent { readonly id: string; readonly status: AgentStatus | string; readonly dmId?: string | undefined; readonly workingIn?: readonly string[] | string | undefined }

/** Every conversation the agent works in now: the server's `workingIn` list, else its own DM. */
export function workingPlaces(a: StatusAgent): string[] {
  if (!isBusy(uiStatus(a.status))) return [];
  const w = a.workingIn;
  if (typeof w === "string") return [w];
  if (w && w.length > 0) return [...w];
  return a.dmId ? [a.dmId] : [];
}

export function workingPlace(a: StatusAgent): string | undefined {
  return workingPlaces(a)[0];
}

export function workingByStatus(agents: readonly StatusAgent[], conversationId: string | undefined): string[] {
  if (!conversationId) return [];
  return agents.filter((a) => workingPlaces(a).includes(conversationId)).map((a) => a.id);
}

/** X (commander on 6b2f242): an external agent's presence from `lastSeenAt` (its client's last authenticated request). */
export const EXTERNAL_CONNECTED_MS = 60_000;
export function externalPresence(lastSeenAt: string | undefined, now: number, ago: (iso: string) => string): { line: string; dot: UiStatus } {
  const at = lastSeenAt ? Date.parse(lastSeenAt) : NaN;
  if (Number.isNaN(at)) return { line: t("settings.pairing.status.never"), dot: "stopped" };
  if (now - at <= EXTERNAL_CONNECTED_MS) return { line: t("settings.pairing.status.connected"), dot: "idle" };
  return { line: t("settings.pairing.status.seen", { ago: ago(lastSeenAt!) }), dot: "stopped" };
}
