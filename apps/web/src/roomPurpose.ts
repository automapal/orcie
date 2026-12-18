/** D106 purpose line: one line of the owner's own words, up to 200 characters (code points) after trimming. Same rules as the
 * server's ROOM_PURPOSE_MAX / ROOM_PURPOSE_BAD (contract, backend 5e083c52): C0/C1 controls, DEL, line and paragraph separators and
 * bidi marks are refused. */
import { t as tr } from "./i18n";

export const ROOM_PURPOSE_MAX = 200;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** Why a purpose can't be saved, or undefined when it can. */
export function purposeProblem(v: string): string | undefined {
  if (CONTROL.test(v)) return tr("room.purpose.oneLine");
  if (purposeLength(v) > ROOM_PURPOSE_MAX) return tr("room.purpose.tooLong", { max: ROOM_PURPOSE_MAX });
  return undefined;
}
/** A room's purpose as the page may show it: a valid non-empty line, else nothing. */
export function roomPurpose(c: object): string | undefined {
  const p = (c as { purpose?: unknown }).purpose;
  if (typeof p !== "string") return undefined;
  const t = p.trim();
  return t && purposeProblem(t) === undefined ? t : undefined;
}
/** Characters as the server counts them: code points after trimming, so an emoji is one. */
export function purposeLength(v: string): number { return [...v.trim()].length; }
