// #183 acceptance audit (D140d slice 2b, board Q172) [automapal-orcie-be-3]: "every server error reason the API returns carries a
// stable code, and the web has en + zh-CN text for each code". One test per criterion: a criterion that holds is a plain `it`, a
// gap is an `it.fails` with the reason. The file is in test/router/ next to the notice guard, because test-groups allows no new
// flat test/ file. The web side of "an unnamed agent reads in Chinese" is apps/web/test/chat/d183-notice-reasons.test.tsx.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTICE_REASONS } from "@orcie/contract";

const src = join(__dirname, "..", "..", "src");
const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : []; });
const all = files(src).map((p) => ({ p: p.slice(src.length), s: readFileSync(p, "utf8") }));
const text = all.map((f) => f.s).join("\n");
const i18n = join(__dirname, "..", "..", "..", "..", "apps", "web", "src", "i18n");
const en = JSON.parse(readFileSync(join(i18n, "en.json"), "utf8")) as Record<string, string>;
const zh = JSON.parse(readFileSync(join(i18n, "zh-CN.json"), "utf8")) as Record<string, string>;

describe("#183 acceptance audit", () => {
  it("1. every notice code in the contract is used by the server", () => {
    expect(NOTICE_REASONS.length).toBeGreaterThan(50);
    expect(NOTICE_REASONS.filter((c) => !text.includes(`"${c}"`))).toEqual([]);
  });

  it("2. every notice code has non-empty en and zh-CN web text", () => {
    // A code's text is notice.reason.<code>, or only variants of it (limit.daily_reached has .tokens and .actions).
    const has = (d: Record<string, string>, c: string) => Object.entries(d).some(([k, v]) => v !== "" && (k === `notice.reason.${c}` || k.startsWith(`notice.reason.${c}.`)));
    const missing = NOTICE_REASONS.flatMap((c) => ([["en", en], ["zh-CN", zh]] as const).filter(([, d]) => !has(d, c)).map(([l]) => `${l}: ${c}`));
    expect(missing).toEqual([]);
  });

  it("3. a notice's params never stand in an empty or English name for a missing agent", () => {
    // Q172: refused_by_host and dm_limit_owner sent `agent: … ?? "the agent"`-style fallbacks, so the zh sentence showed English.
    const bad = all.flatMap(({ p, s }) => [...s.matchAll(/\["[a-z]+\.[a-z_]+", \{[^\]]*?\bagent: [^,}]*\?\? "[^"]*"/g)].map((m) => `${p}: ${m[0].slice(0, 100)}`));
    expect(bad).toEqual([]);
  });

  // Gap: the HTTP API's `{ error: "<code>" }` bodies have stable codes, but the web has no en/zh-CN text keyed by them; a few pages
  // map a handful ad hoc, the rest show the raw code or an English string (follow-up for the #183 owner).
  it.fails("4. every HTTP error code the server returns has en and zh-CN web text (gap: 79 codes, no error.* keys)", () => {
    const codes = [...new Set([...text.matchAll(/\berror: "([a-z][a-z0-9_.]*)"/g)].map((m) => m[1]!))];
    expect(codes.length).toBeGreaterThan(50);
    expect(codes.filter((c) => !en[`error.${c}`] || !zh[`error.${c}`])).toEqual([]);
  });

  // Gap: wake-ups, help resumes and reminders are system lines with no reason code, so the web shows the server's English.
  it.fails("5. wake, help-resume and reminder system lines carry a reason code (gap: they are sent uncoded)", () => {
    const uncoded = all.flatMap(({ p, s }) => [...s.matchAll(/senderId: "(wake|help-resume|reminder)"/g)]
      .filter((m) => !/noticeReason|reasonFields\(/.test(s.slice(s.lastIndexOf("{", m.index), s.indexOf("\n", m.index! + 200))))
      .map((m) => `${p}: ${m[1]}`));
    expect(uncoded).toEqual([]);
  });
});
