// Who is asked and who is only mentioned (spec 01 section 4). Pure functions; no storage.

export interface Member { readonly id: string; readonly name: string }
export interface Addressing { readonly asked: ReadonlySet<string>; readonly mentioned: ReadonlySet<string> }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Letters and digits make a word; names such as "Ada Lovelace" match as a phrase with flexible spacing.
const word = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(name.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}_])`, "iu");
const at = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_])@${esc(name.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}_])`, "iu");
const leading = (name: string) => new RegExp(`^\\s*${esc(name.trim()).replace(/\s+/g, "\\s+")}\\s*[,:]`, "iu");
const ALL = /(?<![\p{L}\p{N}_])(@here|@everyone|everyone|each of you)(?![\p{L}\p{N}_])/iu;

/**
 * Owner: a name as a whole word, `@name`, or "name," / "name:" at the start asks that agent. Agents: only `@name` or a leading
 * "name," / "name:" asks; a bare name is a mention in passing. "@here", "everyone", "each of you" ask every member.
 * `atOnly` is the per-conversation "ask only with @" switch (default off, owner messages only).
 */
export function addressing(text: string, from: "owner" | "agent", members: readonly Member[], opts: { atOnly?: boolean } = {}): Addressing {
  const asked = new Set<string>(); const mentioned = new Set<string>();
  const strict = from === "agent" || opts.atOnly === true;
  for (const m of members) {
    if (at(m.name).test(text) || leading(m.name).test(text)) asked.add(m.id);
    else if (word(m.name).test(text)) (strict ? mentioned : asked).add(m.id);
  }
  if (ALL.test(text)) for (const m of members) asked.add(m.id);
  return { asked, mentioned };
}

/**
 * Who a new message wakes. An owner message naming agents wakes only them; one naming nobody wakes every member. An agent
 * message wakes only the agents it asks (never itself). Everyone else sees it on their next turn.
 */
export function wakeTargets(msg: { text: string; senderId: string; senderRole: "owner" | "member" | "agent" | "system" }, members: readonly Member[], opts: { atOnly?: boolean } = {}): { woken: string[]; asked: ReadonlySet<string> } {
  if (msg.senderRole === "system") return { woken: [], asked: new Set() };
  if (msg.senderRole === "agent") {
    const a = addressing(msg.text, "agent", members.filter((m) => m.id !== msg.senderId), opts);
    return { woken: [...a.asked], asked: a.asked };
  }
  const a = addressing(msg.text, "owner", members, opts);
  return { woken: a.asked.size > 0 ? [...a.asked] : members.map((m) => m.id), asked: a.asked };
}

/** Members named with `@name` in a text. Broadcast forms (@all, everyone) and bare names do not count. */
export function namedWithAt(text: string, members: readonly Member[]): string[] {
  return members.filter((m) => at(m.name).test(text)).map((m) => m.id);
}
