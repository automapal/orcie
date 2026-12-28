// #1601 slice 4a [automapal-orcie-fe-3] (docs/design/plugin-agent-ports.md §2, §3, §4.1, §7): the manifest's `ports.messages` and
// `tools` (slice 1's contract types), and what the approval card asks for them.
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_ID_MAX, PLUGIN_MESSAGE_AS, PLUGIN_PORT_ID, PLUGIN_TOOL_LABELS, PLUGIN_TOOL_NAME,
  type ConversationView, type MessageView, type PluginMessageAs, type PluginMessagesEntry, type PluginToolDecl, type PluginToolLabel,
} from "./contract";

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

/** A thread's line in the picker: its number and the start of its text, plain. */
export function threadLine(msg: MessageView): string {
  const flat = msg.text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return `#${msg.seq} ${chars.length <= 60 ? flat : chars.slice(0, 59).join("").trimEnd() + "\u2026"}`;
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
    if (typeof id !== "string" || !PLUGIN_PORT_ID.test(id) || id.length > PLUGIN_ID_MAX || seen.has(id)) continue;
    if (typeof label !== "string" || label.trim().length < 1 || label.length > PLUGIN_AGENT_LIMITS.messageLabelChars) continue;
    const isAs = (x: unknown): x is PluginMessageAs => (PLUGIN_MESSAGE_AS as readonly unknown[]).includes(x);
    const as = Array.isArray(o.as) ? [...new Set((o.as as unknown[]).filter(isAs))] : [];
    if (as.length === 0 || (as.includes("member") && !people.includes("link"))) continue;
    seen.add(id);
    out.push({ id, label, as });
  }
  return out.slice(0, PLUGIN_AGENT_LIMITS.messagesEntries);
}

/** The well-formed `tools` of an untrusted manifest (§2). */
export function toolEntriesOf(v: unknown): PluginToolDecl[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: PluginToolDecl[] = [];
  for (const e of v as unknown[]) {
    if (typeof e !== "object" || e === null) continue;
    const o = e as Record<string, unknown>;
    const { name, label, description } = o;
    const schema = o.inputSchema as Record<string, unknown> | null | undefined;
    if (typeof name !== "string" || !PLUGIN_TOOL_NAME.test(name) || seen.has(name)) continue;
    if (!(PLUGIN_TOOL_LABELS as readonly unknown[]).includes(label)) continue;
    if (typeof description !== "string" || description.trim().length < 1 || description.length > PLUGIN_AGENT_LIMITS.toolDescriptionChars) continue;
    if (typeof schema !== "object" || schema === null || schema.type !== "object") continue;
    seen.add(name);
    out.push({ name, label: label as PluginToolLabel, description, inputSchema: { type: "object" } });
  }
  return out.slice(0, PLUGIN_AGENT_LIMITS.tools);
}
