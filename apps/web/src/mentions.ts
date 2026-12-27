// @-mention autocomplete (design §7). The inserted name is plain text that the server's router
// already understands; nothing here decides who gets addressed.
export interface Mentionable {
  readonly id: string; readonly name: string; readonly role?: string | undefined;
  /** What goes after the @ when picked, if not the name (D111: `name@<org>` for another Orcie's agent of a clashing name). */
  readonly insert?: string | undefined;
}
export interface MentionQuery { readonly start: number; readonly query: string }

// MentionChips a11y [automapal-orcie-fe-2]: what may come right before the "@". Chinese (and Japanese, Korean) is written without
// spaces, so "请@Ada看看" and "（@Ada）" are mentions; a Latin letter, digit or address character before it ("me@ann.com",
// "x.com/@ann") is not.
export const MENTION_CJK = "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}]";
export const MENTION_NOT_WORD = "[^\\p{L}\\p{N}_.%+\\-/@\\\\=:#&?~\uFF20]";
// #453 [automapal-orcie-fe-4]: the composer opened the list only after a space, so "请@" in Chinese (no spaces) and the
// full-width "＠" a Chinese keyboard types offered no one, though a sent "请@Ada" shows as a chip.
// The list now opens on the same boundary as the chips, on "@" or "＠"; the picked name always goes in with a plain "@".
const QUERY = new RegExp(`(^|${MENTION_CJK}|${MENTION_NOT_WORD})[@\uFF20]([^\\s@\uFF20]{0,40})$`, "u");

/** The "@word" that ends at the caret, if the @ (or a full-width ＠) starts the text or follows a space, CJK or punctuation. */
export function mentionQuery(text: string, caret: number): MentionQuery | undefined {
  const before = text.slice(0, caret);
  const m = QUERY.exec(before);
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
