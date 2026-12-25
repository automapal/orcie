import { createContext } from "react";
import { hueOf } from "./Avatar";

// Names that show as an @mention chip in message text: the agents (and "user") the page knows about. A name that is
// not in the list stays plain text, so an email address or a stray "@word" is never styled as a person.
export const MentionNames = createContext<readonly string[]>([]);

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };
const SKIP = new Set(["code", "inlineCode", "link", "linkReference", "definition", "html"]);
const esc = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// MentionChips a11y [automapal-orcie-fe-2]: what may come right before the "@". Chinese (and Japanese, Korean) is written without
// spaces, so "请@Ada看看" and "（@Ada）" are mentions; a Latin letter, digit or address character before it ("me@ann.com",
// "x.com/@ann") is not.
const CJK = "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}]";
const NOT_WORD = "[^\\p{L}\\p{N}_.%+\\-/@\\\\=:#&?~]";

/** One matcher for the known names, longest first so "@Quiz-bot" is not cut at "@Quiz". Case is ignored, and a name must end
 * at a boundary, so "@Answerers" is not a mention of "Answerer". The text is shown as the writer typed it. */
function matcher(names: readonly string[]): { re: RegExp; canon: Map<string, string> } {
  const canon = new Map<string, string>();
  for (const n of names) if (n !== "" && !canon.has(n.toLowerCase())) canon.set(n.toLowerCase(), n);
  const alt = [...canon.values()].sort((x, y) => y.length - x.length).map(esc).join("|");
  return { re: new RegExp(`(^|${CJK}|${NOT_WORD})@(${alt})(?![A-Za-z0-9_-])`, "giu"), canon };
}

function splitText(value: string, m: { re: RegExp; canon: Map<string, string> }): MdNode[] | null {
  const out: MdNode[] = []; let last = 0, hit = false; m.re.lastIndex = 0;
  for (let x = m.re.exec(value); x; x = m.re.exec(value)) {
    const typed = x[2]!, name = m.canon.get(typed.toLowerCase()); if (!name) continue;
    hit = true; const start = x.index + x[1]!.length;
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    // Becomes <span class="at at-hue-N" data-mention="name">@typed</span>; the colour comes from a fixed class, never an inline style.
    out.push({ type: "mention", data: { hName: "span", hProperties: { className: ["at", `at-hue-${hueOf(name)}`], "data-mention": name } }, children: [{ type: "text", value: `@${typed}` }] });
    last = start + 1 + typed.length;
  }
  if (!hit) return null; if (last < value.length) out.push({ type: "text", value: value.slice(last) }); return out;
}
function walk(node: MdNode, m: { re: RegExp; canon: Map<string, string> }): void {
  if (!node.children || SKIP.has(node.type)) return;
  const next: MdNode[] = [];
  for (const c of node.children) {
    if (c.type === "text" && c.value !== undefined) { const parts = splitText(c.value, m); if (parts) next.push(...parts); else next.push(c); }
    else { walk(c, m); next.push(c); }
  }
  node.children = next;
}
/** remark plugin: wraps known @names in text (not in code or links) in a chip element. */
export function remarkMentions(options: { names: readonly string[] }) {
  const m = options.names.some((n) => n !== "") ? matcher(options.names) : undefined;
  return (tree: MdNode) => { if (m) walk(tree, m); };
}
