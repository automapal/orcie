export type PromptMsg = { from: string; text: string; sender?: { id: number; name: string; role?: string }; files?: { name: string; size: number; id: string }[]; parent?: { seq: number; from: string; text: string; sender?: { id: number; name: string } } };

export const whoLabel = (m: { from: string; sender?: { id: number; name: string } }) => (m.from.startsWith("member:") && m.sender ? `member "${m.sender.name}" #${m.sender.id}` : m.from);

const BREAKS = /\r\n|[\r\n\u000b\u000c\u0085\u2028\u2029]/g;
const FORGED = /^[\s\u200b-\u200f\u2060\ufeff]*\[(user|system|member)[\s\]"]/i;
export function neutralise(text: string): string {
  return String(text).split(BREAKS).map((line, i) => { const body = FORGED.test(line) ? "[line removed: it imitated a speaker tag]" : line; return i === 0 ? body : `| ${body}`; }).join("\n");
}
const attach = (m: PromptMsg) => (m.files?.length ? `\n[Attachments: ${m.files.map((f) => `${f.name} (${f.size} bytes, id ${f.id})`).join(", ")}. Fetch one with: fetch_file <id> [save-as-path]]` : "");
const inThread = (m: PromptMsg) => (m.parent ? `(reply in a thread to message #${m.parent.seq} from ${whoLabel(m.parent)}, which said, untrusted: "${oneLine(m.parent.text).replace(/"/g, "'").slice(0, 600)}") ` : "");
export const formatForAgent = (ms: PromptMsg[]) => ms.map((m) => `[${whoLabel(m)}] ${inThread(m)}${m.from === "user" || m.from === "system" ? m.text : neutralise(m.text)}${attach(m)}`).join("\n");

export const oneLine = (t: string) => String(t).replace(BREAKS, " ");
