// #1364 slice 1 (docs/design/agent-skills-mcp.md §10.2): a connector tool's read/write label and who may trigger a ticked tool.
// Pure: the store keeps the owner's label overrides and each tick's `who`; the server resolves people; the router asks before
// every call. Author: [automapal-orcie-be-2].
import type { McpToolLabel, McpToolWho } from "@orcie/contract";

/** The label from a tool's annotations: read only when it says read-only and not destructive. Unknown is write. */
export function annotationLabel(annotations: unknown): McpToolLabel {
  const a = typeof annotations === "object" && annotations !== null ? (annotations as Record<string, unknown>) : {};
  return a["readOnlyHint"] === true && a["destructiveHint"] !== true ? "read" : "write";
}

/** The effective label: the owner's override wins over the annotations. */
export function toolLabel(annotations: unknown, override: McpToolLabel | undefined): { label: McpToolLabel; labelSource: "annotation" | "owner" } {
  return override ? { label: override, labelSource: "owner" } : { label: annotationLabel(annotations), labelSource: "annotation" };
}

/** A tick's default `who`: anyone who may talk to the agent for a read tool, owners only for a write tool. */
export const defaultWho = (label: McpToolLabel): McpToolWho => (label === "read" ? "owners_and_members" : "owners");

/** A stored or sent `who`, or undefined when it is not one (a stored one that doesn't parse is read as `owners`). */
export function parseWho(v: unknown): McpToolWho | undefined {
  if (v === "owners" || v === "owners_and_members") return v;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const people = o["people"];
  if (Object.keys(o).length !== 1 || !Array.isArray(people) || people.length === 0 || people.length > WHO_PEOPLE_MAX) return undefined;
  if (people.some((p) => typeof p !== "string" || p.length === 0 || p.length > 64)) return undefined;
  return { people: [...new Set(people as string[])].sort() };
}
export const WHO_PEOPLE_MAX = 50;

/** One person behind a turn, as the server resolved them: an owner (in scope for this agent) or anyone else. */
export interface ToolTrigger { readonly id?: string; readonly owner: boolean }

/** Whether `who` lets this person trigger the tool. `people` names exact people; a member with no id never matches it. */
export function whoAllows(who: McpToolWho, t: ToolTrigger): boolean {
  if (who === "owners_and_members") return true;
  if (who === "owners") return t.owner;
  return t.id !== undefined && who.people.includes(t.id);
}

/** The words for a refused trigger: `not allowed for owner` / `not allowed for member`. */
export const notAllowed = (t: ToolTrigger) => `not allowed for ${t.owner ? "owner" : "member"}`;
