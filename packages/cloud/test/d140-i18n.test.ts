// D140: the cloud pages' language choice and their translations. Author: automapal-backend-dev.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCOUNT_MESSAGES, EMAIL_MESSAGES, langOf, tr, ZH } from "../src/i18n.js";

describe("D140 cloud page language", () => {
  it("langOf follows the browser's order and q values; any zh tag gets Simplified Chinese, as in the web app", () => {
    const cases: [string | string[] | undefined, string][] = [
      ["zh-CN", "zh-CN"], ["zh", "zh-CN"], ["ZH-cn", "zh-CN"], ["zh-SG", "zh-CN"], ["zh-Hans-CN", "zh-CN"], ["zh-hans", "zh-CN"],
      ["zh-TW", "zh-CN"], ["zh-Hant-HK", "zh-CN"], ["zhx", "en"], ["zh_CN", "en"],
      ["en-US,zh-CN;q=0.9", "en"], ["de,zh-CN;q=0.9,en;q=0.8", "zh-CN"], ["de,en;q=0.9,zh-CN;q=0.8", "en"],
      ["en;q=0.5,zh-CN", "zh-CN"], ["zh-CN;q=0.5,en;q=0.5", "zh-CN"], ["en;q=0.5,zh-CN;q=0.5", "en"],
      ["zh-CN;q=0", "en"], ["zh-CN;q=2", "en"], ["*", "en"], ["", "en"], [undefined, "en"], [["fr", "zh-CN"], "zh-CN"],
      [`${"x".repeat(600)},zh-CN`, "en"], // only the first 512 characters are read
    ];
    for (const [h, want] of cases) expect(langOf(h), String(h)).toBe(want);
  });

  it("tr fills slots in either language and falls back to English for text it has no translation for", () => {
    expect(tr("zh-CN", "Sign in to {where} as {email}?", { where: "<b>w</b>", email: "<b>e</b>" })).toBe("以 <b>e</b> 的身份登录 <b>w</b>？");
    expect(tr("en", "Sign in to {where} as {email}?", { where: "W", email: "E" })).toBe("Sign in to W as E?");
    expect(tr("zh-CN", "No such text {x}", { x: "1" })).toBe("No such text 1");
    expect(tr("en", "Keep {unknown} slots", {})).toBe("Keep {unknown} slots");
  });

  it("every text web.ts translates has a Chinese entry with the same slots, and the script's messages match in both languages", () => {
    const src = readFileSync(new URL("../src/web.ts", import.meta.url), "utf8");
    // L(res, "…") calls, the texts passed to page()/refuse() and the why tables' values.
    const used = new Set<string>();
    for (const m of src.matchAll(/\bL\(res, "((?:[^"\\]|\\.)*)"/g)) used.add(JSON.parse(`"${m[1]}"`) as string);
    for (const m of src.matchAll(/\btr\(lang, "((?:[^"\\]|\\.)*)"/g)) used.add(JSON.parse(`"${m[1]}"`) as string);
    for (const m of src.matchAll(/\b(?:page|refuse)\(res, [^,]+, "((?:[^"\\]|\\.)*)"/g)) used.add(JSON.parse(`"${m[1]}"`) as string);
    for (const m of src.matchAll(/(?:text|expired|why[^=]*=[^}]*?): "((?:[^"\\]|\\.)*\.)"/g)) used.add(JSON.parse(`"${m[1]}"`) as string);
    for (const m of src.matchAll(/approveRegister\([^)]*?, "((?:[^"\\]|\\.)*)"\)/g)) used.add(JSON.parse(`"${m[1]}"`) as string);
    for (const m of src.matchAll(/\? "((?:[^"\\]|\\.)*)" : "((?:[^"\\]|\\.)*)"/g)) { used.add(m[1]!); used.add(m[2]!); }
    expect(used.size).toBeGreaterThan(50);
    const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    // Texts for people have a space or end in a full stop; codes like "link" are not text.
    const missing = [...used].filter((s) => /[a-z]/.test(s) && /[ .]/.test(s) && !(s in ZH));
    expect(missing).toEqual([]);
    for (const [en, zh] of Object.entries(ZH)) expect(slots(zh), en).toEqual(slots(en));
    expect(Object.keys(EMAIL_MESSAGES["zh-CN"]).sort()).toEqual(Object.keys(EMAIL_MESSAGES.en).sort());
    expect(Object.keys(ACCOUNT_MESSAGES["zh-CN"]).sort()).toEqual(Object.keys(ACCOUNT_MESSAGES.en).sort());
    for (const k of Object.keys(ACCOUNT_MESSAGES.en)) expect(slots(ACCOUNT_MESSAGES["zh-CN"][k]!), k).toEqual(slots(ACCOUNT_MESSAGES.en[k]!));
  });
});
