// Conversation addresses: /c/:id and /c/:id/m/:seq (spec 08, URLs).
// The id from the address ends up in API request paths, so it is validated here before any use.
import { isValidId, isValidSeq } from "./contract";

export type Location =
  | { kind: "home" }
  | { kind: "conversation"; id: string; seq: number | undefined }
  | { kind: "people" }
  | { kind: "settings"; section?: SettingsSection }
  | { kind: "twofa" }
  | { kind: "passwords" }
  | { kind: "org" }
  | { kind: "audit" }
  | { kind: "needs" }
  | { kind: "tasks" }
  | { kind: "agents" }
  | { kind: "reminders"; agentId: string | undefined }
  | { kind: "unknown" };

const UNKNOWN: Location = { kind: "unknown" };

/** D122: the Settings sections, in the sub-nav's order; each has its own address, /settings/<id>. */
export const SETTINGS_SECTIONS = ["account", "signin", "security", "notifications", "providers", "agents", "skills", "connectors", "browser", "safety", "connections", "external", "usage", "export", "system"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export const isSettingsSection = (v: unknown): v is SettingsSection => typeof v === "string" && (SETTINGS_SECTIONS as readonly string[]).includes(v);

export function isValidConversationId(id: string): boolean {
  return isValidId(id);
}

export function parseLocation(pathname: string): Location {
  if (pathname === "/" || pathname === "") return { kind: "home" };
  // One trailing slash is fine; any other empty segment is not.
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (!trimmed.startsWith("/")) return UNKNOWN;
  const parts = trimmed.slice(1).split("/");
  if (parts.some((p) => p.length === 0)) return UNKNOWN;
  if (parts.length === 1 && parts[0] === "people") return { kind: "people" };
  if (parts.length === 1 && parts[0] === "settings") return { kind: "settings" };
  if (parts.length === 2 && parts[0] === "settings" && parts[1] === "two-factor") return { kind: "twofa" };
  if (parts.length === 2 && parts[0] === "settings" && parts[1] === "passwords") return { kind: "passwords" };
  if (parts.length === 2 && parts[0] === "settings" && isSettingsSection(parts[1])) return { kind: "settings", section: parts[1] };
  if (parts.length === 1 && parts[0] === "org") return { kind: "org" };
  if (parts.length === 1 && parts[0] === "audit") return { kind: "audit" };
  if (parts.length === 1 && parts[0] === "needs") return { kind: "needs" };
  if (parts.length === 1 && parts[0] === "tasks") return { kind: "tasks" };
  if (parts.length === 1 && parts[0] === "agents") return { kind: "agents" };
  if (parts[0] === "reminders" && parts.length <= 2) {
    if (parts.length === 1) return { kind: "reminders", agentId: undefined };
    let a: string;
    try { a = decodeURIComponent(parts[1]!); } catch { return UNKNOWN; }
    return isValidId(a) ? { kind: "reminders", agentId: a } : UNKNOWN;
  }
  if (parts[0] !== "c" || parts.length < 2) return UNKNOWN;
  let id: string;
  try {
    id = decodeURIComponent(parts[1]!);
  } catch {
    return UNKNOWN;
  }
  if (!isValidConversationId(id)) return UNKNOWN;
  if (parts.length === 2) return { kind: "conversation", id, seq: undefined };
  if (parts.length === 4 && parts[2] === "m" && /^[1-9][0-9]*$/.test(parts[3]!)) {
    const seq = Number(parts[3]);
    if (!isValidSeq(seq)) return UNKNOWN;
    return { kind: "conversation", id, seq };
  }
  return UNKNOWN;
}

export function formatLocation(loc: Location): string {
  if (loc.kind === "people") return "/people";
  if (loc.kind === "settings") {
    if (loc.section === undefined) return "/settings";
    if (!isSettingsSection(loc.section)) throw new Error("invalid settings section");
    return `/settings/${loc.section}`;
  }
  if (loc.kind === "twofa") return "/settings/two-factor";
  if (loc.kind === "passwords") return "/settings/passwords";
  if (loc.kind === "org") return "/org";
  if (loc.kind === "audit") return "/audit";
  if (loc.kind === "needs") return "/needs";
  if (loc.kind === "tasks") return "/tasks";
  if (loc.kind === "agents") return "/agents";
  if (loc.kind === "reminders") {
    if (loc.agentId === undefined) return "/reminders";
    if (!isValidId(loc.agentId)) throw new Error("invalid agent id");
    return `/reminders/${loc.agentId}`;
  }
  if (loc.kind !== "conversation") return "/";
  if (!isValidConversationId(loc.id)) throw new Error("invalid conversation id");
  const base = `/c/${loc.id}`;
  return loc.seq === undefined ? base : `${base}/m/${loc.seq}`;
}

/** Where the 2FA set-up page goes when done, from its `then`: back to the page that needed it, else home. Fixed values only. */
export function afterTwoFactor(then: string | null): string {
  if (then === "claude") return `${formatLocation({ kind: "settings", section: "providers" })}?open=claude`;
  if (then === "passwords") return formatLocation({ kind: "passwords" });
  return formatLocation({ kind: "home" });
}
