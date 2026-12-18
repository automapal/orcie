// Elapsed-time words for tool calls: a ticking "running for 1m 05s" while a call runs, and a turn total such as
// "38 tool calls · 1 failed · 12m". Pure functions plus one small hook, so the tests can drive them with real timers.
// #189 (D140): the units come from the catalog (en "1m 05s", zh-CN "1分05秒"); the English is unchanged. [automapal-orcie-fe-4]
import { useEffect, useState } from "react";
import { t } from "./i18n";

/** "8s", "1m 05s", "1h 02m". Empty for a missing, bad or negative span. */
export function clock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  if (s < 60) return t("elapsed.s", { s });
  const m = Math.floor(s / 60);
  if (m < 60) return t("elapsed.ms", { m, ss: String(s % 60).padStart(2, "0") });
  return t("elapsed.hm", { h: Math.floor(m / 60), mm: String(m % 60).padStart(2, "0") });
}

/** A turn's length, coarser than clock once it passes ten minutes: "45s", "3m 20s", "12m", "1h 02m". */
export function span(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms >= 600_000 && ms < 3_600_000) return t("elapsed.m", { m: Math.floor(ms / 60_000) });
  return clock(ms);
}

/** From the first call's start to the last call's end (or now, while one still runs). Empty without a usable start. */
export function turnSpan(calls: readonly { startedAt: string; endedAt?: string | undefined }[], now: number): string {
  const starts = calls.map((c) => Date.parse(c.startedAt)).filter(Number.isFinite);
  if (starts.length === 0) return "";
  const running = calls.some((c) => c.endedAt === undefined);
  const ends = calls.map((c) => (c.endedAt === undefined ? NaN : Date.parse(c.endedAt))).filter(Number.isFinite);
  const end = running ? now : ends.length ? Math.max(...ends) : NaN;
  return span(end - Math.min(...starts));
}

/** Date.now(), refreshed every `everyMs` while `on`; frozen otherwise so idle rows don't re-render. */
export function useNow(on: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), Math.max(50, everyMs));
    return () => clearInterval(t);
  }, [on, everyMs]);
  return now;
}
