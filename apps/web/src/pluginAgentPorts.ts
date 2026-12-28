// #1601 slice 4a [automapal-orcie-fe-3] (docs/design/plugin-agent-ports.md §2, §3, §4.1, §7): the manifest's `ports.messages` and
// `tools`, and what the approval card asks for them. These types follow slice 1's manifest schema (§2); once slice 1's contract types
// merge, `PluginMessagesEntry`, `PluginToolEntry` and `AgentPortsManifest` are swapped for the contract imports.
// The approval fields (`messages`, `tools`) wait for slice 2's server; until then they are only sent for a manifest that has them.
import type { ConversationView, PluginManifest } from "./contract";

export type PluginPostAs = "self" | "member";
/** §2 `ports.messages[]`: one `rooms:write` grant. `label` is the plugin's plain text. */
export interface PluginMessagesEntry { readonly id: string; readonly label: string; readonly as: readonly PluginPostAs[] }
/** §2 `tools[]`. `description` is the plugin's plain text. */
export interface PluginToolEntry {
  readonly name: string; readonly label: "read" | "write"; readonly description: string; readonly inputSchema: { readonly type: "object" };
}
/** A manifest as the card reads it: slice 1's `messages` and `tools` on top of today's contract manifest. */
export type AgentPortsManifest = PluginManifest & {
  readonly ports: PluginManifest["ports"] & { readonly messages?: readonly PluginMessagesEntry[] };
  readonly tools?: readonly PluginToolEntry[];
};

/** §2 limits. */
export const PLUGIN_MESSAGES_MAX = 4;
export const PLUGIN_TOOLS_MAX = 16;
export const PLUGIN_MESSAGES_LABEL_CHARS = 40;
export const PLUGIN_TOOL_DESCRIPTION_CHARS = 1024;
export const PLUGIN_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** §3.1: where one ticked entry posts. No `parentSeq`: each post starts a new thread in the room; with it, every post replies there. */
export interface PluginMessagesTarget { readonly conversationId: string; readonly parentSeq?: number }

/** The approve body's additions (§3.1, §4.1, §4.5). */
export interface PluginAgentPortsApproval {
  /** Ticked entries only, each with its target. `asMember` only when the entry allows it, it was ticked and `people:link` is ticked. */
  readonly messages?: readonly { readonly id: string; readonly target: PluginMessagesTarget; readonly asMember?: true }[];
  /** Ticked tools, the agents that get them (none unless chosen), and the write tools whose "Answer its own messages" is ticked. */
  readonly tools?: { readonly names: readonly string[]; readonly agents: readonly string[]; readonly ownMessages: readonly string[] };
}

/** §3.1: rooms that can be a target. Not a DM, not a room shared from a peer Orcie (a mirror), not archived. */
export function targetRooms(cs: readonly ConversationView[]): ConversationView[] {
  return cs.filter((c) => c.kind === "room" && !c.mirror && !c.archived);
}

/** The well-formed `ports.messages` entries of an untrusted manifest (§2); `people` is the manifest's checked people grants. */
export function messagesEntriesOf(v: unknown, people: readonly string[]): PluginMessagesEntry[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: PluginMessagesEntry[] = [];
  for (const e of v as unknown[]) {
    if (typeof e !== "object" || e === null) continue;
    const o = e as Record<string, unknown>;
    const id = o.id, label = o.label;
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id) || id.length > 32 || seen.has(id)) continue;
    if (typeof label !== "string" || label.length < 1 || [...label].length > PLUGIN_MESSAGES_LABEL_CHARS) continue;
    const as = Array.isArray(o.as) ? [...new Set((o.as as unknown[]).filter((x): x is PluginPostAs => x === "self" || x === "member"))] : [];
    if (as.length === 0 || (as.includes("member") && !people.includes("link"))) continue;
    seen.add(id);
    out.push({ id, label, as });
  }
  return out.slice(0, PLUGIN_MESSAGES_MAX);
}

/** The well-formed `tools` of an untrusted manifest (§2). */
export function toolEntriesOf(v: unknown): PluginToolEntry[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: PluginToolEntry[] = [];
  for (const e of v as unknown[]) {
    if (typeof e !== "object" || e === null) continue;
    const o = e as Record<string, unknown>;
    const { name, label, description } = o;
    const schema = o.inputSchema as Record<string, unknown> | null | undefined;
    if (typeof name !== "string" || !PLUGIN_TOOL_NAME.test(name) || seen.has(name)) continue;
    if (label !== "read" && label !== "write") continue;
    if (typeof description !== "string" || description.length < 1 || description.length > PLUGIN_TOOL_DESCRIPTION_CHARS) continue;
    if (typeof schema !== "object" || schema === null || schema.type !== "object") continue;
    seen.add(name);
    out.push({ name, label, description, inputSchema: { type: "object" } });
  }
  return out.slice(0, PLUGIN_TOOLS_MAX);
}
