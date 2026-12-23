// D140: "5 min ago" and "in 3 days" follow the app's language. Author: automapal-frontend-dev.
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { ago, until } from "../../src/relativeTime";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const now = Date.parse("2026-12-17T12:00:00Z");
const at = (ms: number) => new Date(now + ms).toISOString();
describe("D140 relative times", () => {
  it("English stays as it was", () => {
    expect(ago(at(-5 * 60_000), now)).toBe("5 min ago");
    expect(until(at(3 * 86_400_000), now)).toBe("in 3 days");
  });
  it("Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(ago(at(-10_000), now)).toBe("刚刚");
    expect(ago(at(-5 * 60_000), now)).toBe("5 分钟前");
    expect(ago(at(-86_400_000), now)).toBe("昨天");
    expect(until(at(2 * 3_600_000), now)).toBe("2 小时后");
    expect(until(at(86_400_000), now)).toBe("明天");
  });
});
