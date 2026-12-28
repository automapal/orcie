// #1364 slice 1 (docs/design/agent-skills-mcp.md §10.2): a connector tool's read/write label and who may trigger a ticked tool.
// Pure: the store keeps the owner's label overrides and each tick's `who`; the server resolves people; the router asks before
// every call. Author: [automapal-orcie-be-2].
import { createHash } from "node:crypto";
import type { McpToolApproval, McpToolLabel, McpToolWho } from "@orcie/contract";
import { openApiLabel } from "./mcp-openapi.js";

/** The label from a tool's annotations: read only when it says read-only and not destructive. Unknown is write. */
export function annotationLabel(annotations: unknown): McpToolLabel {
  const a = typeof annotations === "object" && annotations !== null ? (annotations as Record<string, unknown>) : {};
  return a["readOnlyHint"] === true && a["destructiveHint"] !== true ? "read" : "write";
}

/**
 * [automapal-orcie-be-4] #1364 §10.2: the label before any owner override. A tool from an OpenAPI import has its operation's
 * HTTP `method` (GET/HEAD read, every other method writes) and no annotations; any other tool takes its annotations' label.
 */
export function defaultLabel(annotations: unknown, method?: string): { label: McpToolLabel; labelSource: "annotation" | "openapi" } {
  return method !== undefined ? { label: openApiLabel(method), labelSource: "openapi" } : { label: annotationLabel(annotations), labelSource: "annotation" };
}

/**
 * [automapal-orcie-be-4] `set_by` of a label row Orcie wrote itself, not the owner: a tool whose annotations say read, held at
 * write because a Refresh changed its annotations or input schema (§10.2). The owner setting any label, or null, ends the hold.
 */
export const LABEL_HELD_BY = "orcie:tool_changed";

/**
 * The effective label: the owner's override wins over the annotations; a held tool (above) is write until the owner looks again.
 * `labelHeld` says why an annotated read tool shows as write.
 */
export function toolLabel(annotations: unknown, override: { readonly label: McpToolLabel; readonly setBy: string } | undefined, method?: string): { label: McpToolLabel; labelSource: "annotation" | "owner" | "openapi"; labelHeld?: true } {
  if (override?.setBy === LABEL_HELD_BY) return { label: "write", labelSource: defaultLabel(annotations, method).labelSource, labelHeld: true };
  return override ? { label: override.label, labelSource: "owner" } : defaultLabel(annotations, method);
}

/** JSON with object keys sorted, so a server listing the same annotations or schema in another key order isn't a change. */
const canonicalJson = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonicalJson).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v) ?? "null";

/** `method` only for a tool from an OpenAPI import (its operation's HTTP method). */
interface ListedTool { readonly name: string; readonly inputSchema?: unknown; readonly annotations?: unknown; readonly method?: string }
const isRead = (t: ListedTool) => defaultLabel(t.annotations, t.method).label === "read";
/**
 * [automapal-orcie-be-4] §10.2: the tools to hold at write after a Refresh. A tool that was listed before, whose annotations or
 * input schema changed, whose annotations now say read, and that has no label row (the owner's override wins; an existing hold stays).
 * A new tool isn't a change: it takes its annotations' label.
 */
export function toolsToHold(before: readonly ListedTool[] | undefined, after: readonly ListedTool[], rows: Readonly<Record<string, unknown>>): string[] {
  const was = new Map((before ?? []).map((t) => [t.name, t]));
  return after.filter((t) => {
    const o = was.get(t.name);
    return !!o && !Object.hasOwn(rows, t.name) && isRead(t)
      && (canonicalJson(o.annotations) !== canonicalJson(t.annotations) || canonicalJson(o.inputSchema) !== canonicalJson(t.inputSchema)
        || (o.method ?? "").toUpperCase() !== (t.method ?? "").toUpperCase());
  }).map((t) => t.name);
}

/**
 * [automapal-orcie-be-3] §10.2: the tools to hold at write because a Refresh dropped them: listed before, annotated read, no label
 * row. Ticks outlive a tool leaving the list, so without this a tool could come back changed at the next Refresh as a "new" tool
 * and keep its read (and its members' default who) with no owner look.
 */
export function toolsGone(before: readonly ListedTool[] | undefined, after: readonly ListedTool[], rows: Readonly<Record<string, unknown>>): string[] {
  const now = new Set(after.map((t) => t.name));
  return (before ?? []).filter((t) => !now.has(t.name) && !Object.hasOwn(rows, t.name) && isRead(t)).map((t) => t.name);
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

/**
 * #1604 [automapal-orcie-be] (docs/design/agent-skills-mcp.md §10.2 slice 2): whether this call goes to the owner first. Read
 * tools never ask. A write tool asks when its tick says always (the default for a tick with no approval) and, even with never,
 * in a tainted turn.
 */
export const needsApproval = (label: McpToolLabel, approval: McpToolApproval | undefined, tainted: boolean): boolean =>
  label === "write" && (tainted || (approval ?? "always") === "always");

/** JSON with object keys sorted and no whitespace, so the same arguments always hash the same. */
export function argsJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => argsJson(x === undefined ? null : x)).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${argsJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
export const argsHash = (args: unknown): string => createHash("sha256").update(argsJson(args ?? {})).digest("hex");
/** The approval's action: one grant covers exactly this tool with exactly these arguments. */
export const mcpAction = (server: string, tool: string, hash: string) => `mcp ${server}.${tool} ${hash}`;
