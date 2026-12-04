/**
 * Live activity lines for the owner (web-ui design §6 and §8.3). The summary is built here, from the tool name and an explicit
 * allow-list of argument fields per platform tool. Tool output, message text, notes and anything from the vault are never used,
 * and a tool that is not listed shows its name only.
 */
export const ACTIVITY_SUMMARY_MAX = 120;

/** The one argument field shown for each platform tool; the rest of the arguments are never read. */
const SHOWN_ARG: Readonly<Record<string, string | undefined>> = {
  recall: "query",
  read_room: "conversationId",
  send_message: "conversationId",
  hire_agent: "name",
  create_room: "title",
};

const PLATFORM_PREFIX = "mcp__orcie__";
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** A tool name fit to show: platform tools lose their MCP prefix; anything odd becomes "tool". */
export function toolLabel(name: string): string {
  const n = name.startsWith(PLATFORM_PREFIX) ? name.slice(PLATFORM_PREFIX.length) : name;
  return SAFE_NAME.test(n) ? n : "tool";
}

/** True for a provider stream event that reports a platform tool call; those are shown from the call itself, not twice. */
export const isPlatformToolEvent = (name: string) => name.startsWith(PLATFORM_PREFIX);

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();

function cut(s: string, max: number): string {
  const chars = [...s];
  return chars.length <= max ? s : chars.slice(0, Math.max(0, max - 1)).join("").trimEnd() + "…";
}

/** "tool" or "tool "argument"", at most ACTIVITY_SUMMARY_MAX characters. */
export function activitySummary(name: string, args?: unknown): string {
  const label = toolLabel(name);
  const field = Object.prototype.hasOwnProperty.call(SHOWN_ARG, label) ? SHOWN_ARG[label] : undefined;
  let shown = "";
  if (field && typeof args === "object" && args !== null && !Array.isArray(args)) {
    const v = (args as Record<string, unknown>)[field];
    if (typeof v === "string") shown = clean(v.slice(0, 1000));
  }
  if (!shown) return cut(label, ACTIVITY_SUMMARY_MAX);
  const room = ACTIVITY_SUMMARY_MAX - [...label].length - 3; // space and two quotes
  return room < 2 ? cut(label, ACTIVITY_SUMMARY_MAX) : `${label} "${cut(shown, room)}"`;
}
