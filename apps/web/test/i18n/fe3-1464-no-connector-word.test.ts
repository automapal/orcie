// #1464 [automapal-orcie-fe-3]: users see one word, "Plugins". No en or zh-CN string the page shows may say "connector" (or the
// zh 连接器 / 連接器). Keys, routes, APIs and error codes keep their old names; only the words people read are checked here.
import { describe, expect, it } from "vitest";
import { catalogs } from "../../src/i18n";

const WORD = /connector|连接器|連接器/i;
const texts = (e: unknown): string[] => (typeof e === "string" ? [e] : Object.values(e as Record<string, string>));

describe("#1464 the catalogs say plugin, never connector", () => {
  it.each(["en", "zh-CN"] as const)("%s has no connector word in any shown string", (locale) => {
    const cat = catalogs[locale] as Record<string, unknown>;
    const hits = Object.entries(cat).filter(([, v]) => texts(v).some((s) => WORD.test(s))).map(([k]) => k);
    expect(hits).toEqual([]);
  });

  it("the guard itself catches each spelling", () => {
    for (const s of ["Connectors", "Forget connector", "连接器", "連接器"]) expect(WORD.test(s)).toBe(true);
    expect(WORD.test("Plugins")).toBe(false);
  });
});
