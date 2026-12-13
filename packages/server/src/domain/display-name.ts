// Display names of members (spec 04 section 5). Pure: no I/O, no clock.
// A member chooses nothing here (the name comes from their Google account), but it is shown to agents and people next to what they say,
// so it must not pass for the owner, an agent, a room, "user" or "system", and must not hide look-alike letters.

/** Letters from Cyrillic and Greek that look like Latin ones, mapped to the Latin letter. Not complete; it covers the usual swaps. */
const LOOKALIKE: Record<string, string> = {
  а: "a", в: "b", с: "c", е: "e", н: "h", к: "k", м: "m", о: "o", р: "p", т: "t", у: "y", х: "x", і: "i", ј: "j", ѕ: "s", ԁ: "d", ԛ: "q", ԝ: "w", һ: "h", ӏ: "l",
  α: "a", β: "b", ε: "e", η: "n", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", γ: "y",
};
// Control, format (zero-width, bidi marks and isolates) and private-use characters.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu;

/** The form two names are compared in: normalised, accents and invisibles gone, lower case, look-alikes mapped to Latin. */
export function nameKey(name: string): string {
  const base = name.normalize("NFKD").replace(/\p{M}/gu, "").replace(INVISIBLE, "").toLowerCase();
  return [...base].map((c) => LOOKALIKE[c] ?? c).join("").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const script = (c: string): "latin" | "cyrillic" | "greek" | undefined =>
  /\p{Script=Latin}/u.test(c) ? "latin" : /\p{Script=Cyrillic}/u.test(c) ? "cyrillic" : /\p{Script=Greek}/u.test(c) ? "greek" : undefined;

/** A word that mixes Latin with Cyrillic or Greek letters is how a look-alike is hidden ("pаypal"). */
function mixedScript(name: string): boolean {
  return name.split(/[^\p{L}\p{N}]+/u).some((w) => new Set([...w].map(script).filter(Boolean)).size > 1);
}

export const NAME_MAX = 40;

/**
 * The name to show for a member. `taken` holds the names that must stay unmistakable: the owner, every agent, every room, and the
 * display names of other people. A name that equals one of them, or "user" or "system", gets " (member)". A name that mixes
 * look-alike scripts is replaced by `fallback` (the part of the email before the "@", cleaned), or "Member" when that is empty too.
 */
export function sanitizeDisplayName(raw: string, taken: Iterable<string>, fallback = ""): string {
  const clean = (s: string) => s.normalize("NFC").replace(INVISIBLE, "").replace(/\s+/gu, " ").trim().slice(0, NAME_MAX).trim();
  let name = clean(raw);
  if (name === "" || mixedScript(name)) name = clean(fallback.split("@")[0] ?? "");
  if (name === "" || mixedScript(name)) name = "Member";
  const reserved = new Set(["owner", "user", "system", ...[...taken].map(nameKey)]);
  if (reserved.has(nameKey(name))) name = `${name.slice(0, NAME_MAX - 9).trim()} (member)`;
  return name;
}

/** D105: a name the owner sends to other Orcies must not give away their sign-in address: no email-like text (anything with an
 *  "@" in it) and not the part before the "@" of one of their own addresses, compared without case, spaces, dots, dashes or
 *  underscores (so "dana.lee" and "Dana Lee" both match dana.lee@…). */
export function revealsEmail(name: string, ownEmails: Iterable<string | undefined>): boolean {
  if (name.includes("@") || name.includes("＠")) return true;
  const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s._\-+]/gu, "");
  const k = key(name);
  for (const e of ownEmails) {
    const local = e?.split("@")[0]?.split("+")[0] ?? "";
    if (local && key(local) === k) return true;
  }
  return false;
}
