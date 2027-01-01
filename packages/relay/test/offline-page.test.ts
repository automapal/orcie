// #644: the not-connected page, its three cases, two languages, and the headers. Author: automapal-orcie-fe-3.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OFF_TEXT_EN, OFFLINE_CSP, offlineHeaders, offlinePage, pickLang, seenDay } from "../src/offline-page.js";

const DAY = Date.UTC(2026, 11, 22, 18, 30, 5);

describe("#644 offline page", () => {
  it("picks zh-CN only when a Simplified zh tag ranks first among zh and en", () => {
    expect(pickLang(undefined)).toBe("en");
    expect(pickLang("")).toBe("en");
    expect(pickLang("zh-CN,zh;q=0.9,en;q=0.8")).toBe("zh-CN");
    expect(pickLang("zh")).toBe("zh-CN");
    expect(pickLang("zh-Hans-CN")).toBe("zh-CN");
    expect(pickLang("en-US,en;q=0.9,zh-CN;q=0.8")).toBe("en");
    expect(pickLang("fr,zh-CN;q=0.5,en;q=0.4")).toBe("zh-CN");
    expect(pickLang("en;q=0.5,zh;q=0.9")).toBe("zh-CN");
    expect(pickLang("zh-TW,zh;q=0.9")).toBe("en");
    expect(pickLang("zh-HK")).toBe("en");
    expect(pickLang("zh-Hant-TW")).toBe("en");
    expect(pickLang("zh;q=0,en")).toBe("en");
    expect(pickLang("fr-FR")).toBe("en");
    expect(pickLang("zh,".repeat(300))).toBe("en"); // too long: never parsed
  });

  it("writes the day only (UTC), never the time", () => {
    expect(seenDay(DAY, "en")).toBe("22 December 2026");
    expect(seenDay(DAY, "zh-CN")).toBe("2026年12月22日");
    expect(seenDay(Date.UTC(2026, 0, 1, 0, 0), "en")).toBe("1 January 2026");
    const p = offlinePage("offline", "en", DAY);
    expect(p).toContain("Last seen 22 December 2026.");
    expect(p).not.toMatch(/18:30|18\.30/);
  });

  it("tells the three cases apart, each with the right steps", () => {
    const off = offlinePage("off", "en");
    expect(off).toContain(OFF_TEXT_EN.replace("'", "&#39;"));
    expect(off).toContain("Settings &gt; Connections &gt; Automapal cloud");
    expect(off).not.toContain("orcie setup");
    const never = offlinePage("never", "en", DAY);
    expect(never).toContain("hasn&#39;t connected to the cloud yet");
    expect(never).not.toContain("Last seen"); // never shows a day even if given one
    expect(never).toMatch(/<ol><li>[^<]*Settings[^<]*<\/li><li>[^<]*<code>sudo orcie setup --server<\/code> \(on a Mac, <code>orcie connect<\/code>\)[^<]*cloud link[^<]*<\/li><\/ol>/);
    const offline = offlinePage("offline", "en");
    expect(offline).toContain("isn&#39;t connected right now");
    expect(offline).not.toContain("Last seen"); // no day known: none shown
    expect(offlinePage("offline", "en", NaN)).not.toContain("Last seen");
  });

  it("has a zh-CN page for each case", () => {
    expect(offlinePage("off", "zh-CN")).toContain("云端访问已关闭");
    expect(offlinePage("never", "zh-CN")).toContain("还没有连接过云端");
    const p = offlinePage("offline", "zh-CN", DAY);
    expect(p).toContain('<html lang="zh-CN">');
    expect(p).toContain("最近一次在线：2026年12月22日。");
    expect(p).toContain("<code>sudo orcie setup --server</code>");
    expect(p).toContain("“设置”");
  });

  it("is one static, accessible page: lang, viewport, title, h1, no script, no link, no form", () => {
    for (const kind of ["off", "never", "offline"] as const) for (const lang of ["en", "zh-CN"] as const) {
      const p = offlinePage(kind, lang, DAY);
      expect(p).toMatch(/^<!doctype html><html lang="(en|zh-CN)">/);
      expect(p).toContain('<meta name="viewport" content="width=device-width,initial-scale=1">');
      expect(p).toContain('<meta name="robots" content="noindex">');
      expect(p).toMatch(/<title>[^<]+<\/title>/);
      expect(p.match(/<h1>/g)).toHaveLength(1);
      expect(p).toContain("<main>");
      expect(p).not.toMatch(/<script|<a\s|<form|<img|<link|url\(|@import/i);
    }
  });

  it("sends the headers: CSP with no fetches, no-store, nosniff, language, length in bytes", () => {
    const zh = offlinePage("offline", "zh-CN", DAY);
    const h = offlineHeaders(zh);
    expect(h["content-security-policy"]).toBe(OFFLINE_CSP);
    expect(OFFLINE_CSP).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(h["cache-control"]).toBe("no-store");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["content-type"]).toBe("text/html; charset=utf-8");
    expect(h["content-language"]).toBe("zh-CN");
    expect(h["vary"]).toBe("accept-language");
    expect(Number(h["content-length"])).toBe(Buffer.byteLength(zh));
    expect(Number(h["content-length"])).toBeGreaterThan(zh.length); // bytes, not UTF-16 units
    expect(offlineHeaders(offlinePage("never", "en"))["content-language"]).toBe("en");
  });

  // #665: the step names the switch the owner actually sees; reading the web app's strings stops the two drifting apart.
  // [automapal-orcie-be]
  it("names the real Settings section and button, word for word from the web app's en and zh-CN strings", () => {
    for (const lang of ["en", "zh-CN"] as const) {
      const words = JSON.parse(readFileSync(new URL(`../../../apps/web/src/i18n/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>;
      const label = words["settings.cloud.access.expose"]!, heading = words["settings.cloud.heading"]!, section = words["settings.section.connections"]!;
      expect(label).toBeTruthy();
      expect(heading).toBeTruthy();
      for (const kind of ["off", "never", "offline"] as const) {
        const p = offlinePage(kind, lang, DAY);
        expect(p).toContain(`\u201c${label}\u201d`);
        expect(p.indexOf(section), `${lang} ${kind}: Connections before the heading (Q82)`).toBeGreaterThan(0);
        expect(p.indexOf(heading, p.indexOf(section))).toBeGreaterThan(p.indexOf(section));
        expect(p).not.toContain(lang === "en" ? "turn on cloud access" : "开启云端访问");
      }
    }
  });
});
