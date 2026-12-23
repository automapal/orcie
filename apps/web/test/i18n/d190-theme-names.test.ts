// #190: the sidebar's colour names are words the person reads, so each has en and zh-CN text. [automapal-orcie-fe]
import { describe, expect, it } from "vitest";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";
import { THEMES } from "../../src/themes";

describe("#190 theme names", () => {
  it("every theme has a name in both languages, and zh-CN is not the English", () => {
    const E = en as unknown as Record<string, string>;
    const Z = zh as unknown as Record<string, string>;
    for (const { id } of THEMES) {
      const k = `side.theme.${id}`;
      expect(E[k], k).toBeTruthy();
      expect(Z[k], k).toBeTruthy();
      expect(Z[k]).not.toBe(E[k]);
    }
  });
});
