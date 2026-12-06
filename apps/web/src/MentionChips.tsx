import { createContext } from "react";
import { hueOf } from "./Avatar";

// Names that show as an @mention chip in message text: the agents (and "user") the page knows about. A name that is
// not in the list stays plain text, so an email address or a stray "@word" is never styled as a person.
export const MentionNames = createContext<readonly string[]>([]);

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };
const SKIP = new Set(["code", "inlineCode", "link", "linkReference", "definition", "html"]);
const AT = /(^|[\s(])@([a-z][a-z0-9-]*)/g;

function splitText(value: string, names: ReadonlySet<string>): MdNode[] | null {
  const out: MdNode[] = []; let last = 0, hit = false; AT.lastIndex = 0;
  for (let m = AT.exec(value); m; m = AT.exec(value)) {
    const name = m[2]!; if (!names.has(name)) continue;
    hit = true; const start = m.index + m[1]!.length;
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    // Becomes <span class="at at-hue-N" data-mention="name">@name</span>; the colour comes from a fixed class, never an inline style.
    out.push({ type: "mention", data: { hName: "span", hProperties: { className: ["at", `at-hue-${hueOf(name)}`], "data-mention": name } }, children: [{ type: "text", value: `@${name}` }] });
    last = start + 1 + name.length;
  }
  if (!hit) return null; if (last < value.length) out.push({ type: "text", value: value.slice(last) }); return out;
}
function walk(node: MdNode, names: ReadonlySet<string>): void {
  if (!node.children || SKIP.has(node.type)) return;
  const next: MdNode[] = [];
  for (const c of node.children) {
    if (c.type === "text" && c.value !== undefined) { const parts = splitText(c.value, names); if (parts) next.push(...parts); else next.push(c); }
    else { walk(c, names); next.push(c); }
  }
  node.children = next;
}
/** remark plugin: wraps known @names in text (not in code or links) in a chip element. */
export function remarkMentions(options: { names: readonly string[] }) {
  const names = new Set(options.names);
  return (tree: MdNode) => { if (names.size) walk(tree, names); };
}
