import { getLocale, t as tr } from "./i18n";
// D140: the words follow the app's language; English by default.
/** "just now", "5 min ago", "3 h ago", "2 days ago", or the date for anything older than a week. */
export function ago(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return tr("time.justNow");
  const m = Math.round(s / 60);
  if (m < 60) return tr("time.minAgo", { count: m });
  const h = Math.round(m / 60);
  if (h < 24) return tr("time.hAgo", { count: h });
  const d = Math.round(h / 24);
  if (d < 7) return d === 1 ? tr("time.yesterday") : tr("time.daysAgo", { count: d });
  return new Date(t).toLocaleDateString(getLocale(), { month: "short", day: "numeric", year: "numeric" });
}

/** Time until a future moment: "in 13 days", or the date when it is more than a week away. */
export function until(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((t - now) / 1000));
  if (s < 60) return tr("time.now");
  const m = Math.round(s / 60);
  if (m < 60) return tr("time.inMin", { count: m });
  const h = Math.round(m / 60);
  if (h < 24) return tr("time.inH", { count: h });
  const d = Math.round(h / 24);
  if (d <= 7) return d === 1 ? tr("time.tomorrow") : tr("time.inDays", { count: d });
  return tr("time.onDate", { date: new Date(t).toLocaleDateString(getLocale(), { month: "short", day: "numeric", year: "numeric" }) });
}
