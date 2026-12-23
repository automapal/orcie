// Lead #44: every date and time on screen follows the language chosen in Orcie, through formatDate (src/i18n/dates.ts).
// Before, the Audit log's and the activity feed's hover times used the browser's language (toLocaleString() with no locale),
// so a Chinese screen showed "12/4/2026, 10:00:00 AM". The guard at the end fails on a new date call that skips formatDate.
// English stays as it was. Author: automapal-orcie-fe-3.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeActivity, type Api } from "../../src/api";
import { ActivityFeed } from "../../src/ActivityFeed";
import { AuditPage } from "../../src/AuditPage";
import { setLocale } from "../../src/i18n";
import { FULL, formatDate } from "../../src/i18n/dates";
import { headingFor, shortTime } from "../../src/timeline";
import { ago, until } from "../../src/relativeTime";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
// Local noon, so the calendar day is 4 December in every time zone (commander's Mac is America/Los_Angeles, CI is UTC).
const AT = new Date(2026, 11, 4, 12).toISOString();
/** A fixed UTC instant, only for formats that name their time zone. */
const AT_UTC = "2026-12-04T10:00:00Z";
const audit = () => render(<AuditPage api={{ audit: async () => [{ id: 1, at: AT, kind: "agent.laid_off", detail: "", agentId: "w1" }] } as unknown as Api}
  onSignedOut={() => undefined} onOpenConversation={() => undefined} agentName={() => "Writer"} conversationTitle={() => undefined} />);
const feed = () => render(<ActivityFeed api={{ activity: async () => normalizeActivity([{ id: 1, agentId: "echo", conversationId: "dm-echo", tool: "Bash", summary: "ls", startedAt: AT }]) } as unknown as Api}
  agents={[{ id: "echo", name: "echo" }]} conversationTitle={() => undefined} isWorking={() => false} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
const ENGLISH = /\b(AM|PM|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun)/;
const titleOf = async () => (await screen.findByText((_, el) => el?.tagName === "TIME")).getAttribute("title") ?? "";

describe("dates and times follow Orcie's language", () => {
  it("the Audit log's hover time is in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    audit();
    const title = await titleOf();
    expect(title).toBe(formatDate(AT, FULL));
    expect(title).toMatch(/^2026\/12\/4 /);
    expect(title).not.toMatch(ENGLISH);
  });

  it("the activity feed's hover time is in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    feed();
    const title = await titleOf();
    expect(title).toMatch(/^2026\/12\/4 /);
    expect(title).not.toMatch(ENGLISH);
  });

  it("message times, day headings and far dates are in Chinese", () => {
    act(() => setLocale("zh-CN"));
    const now = new Date(2026, 11, 18, 12);
    expect(headingFor(new Date(2026, 11, 4, 10), now)).toMatch(/12月4日/);
    expect(shortTime(AT)).not.toMatch(ENGLISH);
    expect(ago(AT, now.getTime())).toMatch(/2026年12月4日/);
    expect(until(new Date(2027, 1, 1, 12).toISOString(), now.getTime())).toMatch(/2027年2月1日/);
  });

  it("English is as it was", async () => {
    audit();
    expect(await titleOf()).toBe(new Date(AT).toLocaleString("en-US")); // what a bare toLocaleString() showed
    expect(formatDate(AT_UTC, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }, { en: "en-GB" })).toBe("10:00");
    expect(formatDate(AT_UTC, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })).toBe("December 4, 2026");
  });

  it("no screen formats a date without formatDate (the guard itself)", () => {
    const src = join(__dirname, "../../src");
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(p); } };
    walk(src);
    const bad = files.filter((f) => !f.endsWith(join("i18n", "dates.ts"))).flatMap((f) => readFileSync(f, "utf8").split("\n").map((l, i) => ({ f, i, l })))
      .filter(({ l }) => /\.toLocale(Date|Time)String\(|new Date\([^)]*\)\.toLocaleString\(|Intl\.DateTimeFormat\(/.test(l))
      .map(({ f, i }) => `${f.slice(src.length + 1)}:${i + 1}`);
    expect(bad, "use formatDate from src/i18n/dates.ts so the date follows Orcie's language").toEqual([]);
  });
});
