// @-mention autocomplete (design §7). The inserted name is plain text that the server's router
// already understands; nothing here decides who gets addressed.
export interface Mentionable {
  readonly id: string; readonly name: string; readonly role?: string | undefined;
  /** What goes after the @ when picked, if not the name (D111: `name@<org>` for another Orcie's agent of a clashing name). */
  readonly insert?: string | undefined;
}
export interface MentionQuery { readonly start: number; readonly query: string }

/** The "@word" that ends at the caret, if the @ starts the text or follows whitespace. */
export function mentionQuery(text: string, caret: number): MentionQuery | undefined {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!m) return undefined;
  return { start: before.length - m[2]!.length - 1, query: m[2]! };
}

export function matchMentionables(all: readonly Mentionable[], query: string, limit = 8): readonly Mentionable[] {
  const q = query.toLowerCase();
  const prefix = all.filter((p) => p.name.toLowerCase().startsWith(q));
  const contains = all.filter((p) => !p.name.toLowerCase().startsWith(q) && p.name.toLowerCase().includes(q));
  return [...prefix, ...contains].slice(0, limit);
}

export function insertMention(text: string, q: MentionQuery, name: string): { text: string; caret: number } {
  const end = q.start + 1 + q.query.length;
  const inserted = `@${name} `;
  return { text: text.slice(0, q.start) + inserted + text.slice(end), caret: q.start + inserted.length };
}
