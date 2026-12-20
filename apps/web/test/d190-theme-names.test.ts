// #190: the sidebar's colour names are words the person reads, so each has en and zh-CN text. [automapal-orcie-fe]
import { describe, expect, it } from "vitest";
import en from "../src/i18n/en.json";
import zh from "../src/i18n/zh-CN.json";
import { THEMES } from "../src/themes";

describe("#190 theme names", () => {
  it("every theme has a name in both languages, and zh-CN is not the English", () => {
    for (const { id } of THEMES) {
      const k = `side.theme.${id}`;
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect((zh as Record<string, string>)[k], k).toBeTruthy();
      expect((zh as Record<string, string>)[k]).not.toBe((en as Record<string, string>)[k]);
    }
  });
});
