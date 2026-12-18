// Every date and time on screen goes through formatDate, so it follows the language chosen in Orcie (getLocale), never
// the browser's. A bare toLocaleString() or toLocale*String([]) used the browser's language and left "Sat 12:00 AM" on a
// Chinese screen (zh-CN sweep, lead #44). Author: automapal-orcie-fe-3.
import { getLocale } from "./index";

export type When = string | number | Date;
/** The full date and time, for a hover title: the same parts a bare toLocaleString() shows, so English reads as before. */
export const FULL: Intl.DateTimeFormatOptions = { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" };

/** `opts` must name what to show (a part such as hour, or dateStyle/timeStyle). `en` swaps the English form, e.g. "en-GB"
 *  for a 24-hour clock or day-month order where a screen wants it; other languages are never swapped. */
export function formatDate(v: When, opts: Intl.DateTimeFormatOptions, o: { en?: string } = {}): string {
  const l = getLocale();
  return new Date(v).toLocaleString(l === "en" && o.en ? o.en : l, opts);
}
