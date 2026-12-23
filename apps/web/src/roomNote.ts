/** D91 point 4 room note: the owner's standing instructions for one room, edited in the room settings. Up to 2000 characters
 * (code points) after trimming. Agents append lines with `room_note`, so line breaks are allowed; every other control character
 * the purpose refuses (tabs, carriage returns, C0/C1, DEL, line and paragraph separators, bidi marks) is refused here too
 * (design: #198 comment 7994399110). The note stays on this Orcie and only the owner's view of a room carries it. */
import { t as tr } from "./i18n";
import { ROOM_NOTE_MAX } from "./contract";

export { ROOM_NOTE_MAX };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** The text as the server stores it (cleanRoomNote): Windows line ends become "\n", each line loses its trailing spaces, and the whole note is trimmed. */
export function cleanNote(v: string): string { return v.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim(); }
/** Characters as the server counts them: code points of the cleaned note, so an emoji is one. */
export function noteLength(v: string): number { return [...cleanNote(v)].length; }
/** Why a note can't be saved, or undefined when it can. */
export function noteProblem(v: string): string | undefined {
  if (CONTROL.test(cleanNote(v))) return tr("room.note.plain");
  if (noteLength(v) > ROOM_NOTE_MAX) return tr("room.purpose.tooLong", { max: ROOM_NOTE_MAX });
  return undefined;
}
/** A room's note as the page may show it: a valid non-empty note from the owner's view, else nothing. */
export function roomNote(c: object): string | undefined {
  const n = (c as { note?: unknown }).note;
  if (typeof n !== "string") return undefined;
  const t = cleanNote(n);
  return t && noteProblem(t) === undefined ? t : undefined;
}
