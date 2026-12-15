/** D106 purpose line: one line of the owner's own words, up to 200 characters; control characters are refused (backend). */
export const ROOM_PURPOSE_MAX = 200;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Why a purpose can't be saved, or undefined when it can. */
export function purposeProblem(v: string): string | undefined {
  if (CONTROL.test(v)) return "Use one line, without tabs.";
  if (v.trim().length > ROOM_PURPOSE_MAX) return `Up to ${ROOM_PURPOSE_MAX} characters.`;
  return undefined;
}
/** A room's purpose as the page may show it: a valid non-empty line, else nothing. */
export function roomPurpose(c: object): string | undefined {
  const p = (c as { purpose?: unknown }).purpose;
  if (typeof p !== "string") return undefined;
  const t = p.trim();
  return t && purposeProblem(t) === undefined ? t : undefined;
}
