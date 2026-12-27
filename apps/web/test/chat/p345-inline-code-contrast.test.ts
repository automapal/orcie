// #345 UI review [automapal-orcie-fe-2]: inline code in a message (.post-body code) is 4.5:1 or better (WCAG 1.4.3) on its own
// background, on the page and on a hovered row (4% --fg), in light and dark. Read from styles.css, so a changed colour is checked.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
type RGB = [number, number, number];
const hex = (s: string): RGB => { const h = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join("") : s.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB; };
const mix = (a: RGB, b: RGB, p: number): RGB => a.map((x, i) => x * p + b[i]! * (1 - p)) as RGB;
const lum = (c: RGB) => { const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => p - q); return (y! + 0.05) / (x! + 0.05); };
const rootVar = (dark: boolean, name: string): RGB => {
  const block = dark ? /prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(css)![1]! : /^:root\s*\{([^}]*)\}/m.exec(css)![1]!;
  return hex(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,6})\\b`).exec(block)![1]!);
};
// The last `.post-body code { … color: color-mix(in srgb, #xxxxxx N%, var(--fg)) }` that applies in each scheme wins.
const rules = [...css.matchAll(/(@media \(prefers-color-scheme: dark\) \{\s*)?\.post-body code\s*\{[^}]*?color:\s*color-mix\(in srgb,\s*(#[0-9a-fA-F]{6})\s+(\d+)%,\s*var\(--fg\)\)/g)]
  .map((m) => ({ dark: !!m[1], tint: hex(m[2]!), p: Number(m[3]) / 100 }));
const ruleFor = (dark: boolean) => [...rules].reverse().find((r) => r.dark === dark) ?? [...rules].reverse().find((r) => !r.dark)!;

describe("inline code colour", () => {
  it("reads the code colour rule", () => { expect(rules.some((r) => !r.dark)).toBe(true); });
  for (const dark of [false, true]) {
    it(`is 4.5:1 or better in ${dark ? "dark" : "light"} on the page and on a hovered row`, () => {
      const bg = rootVar(dark, "bg"), fg = rootVar(dark, "fg"), r = ruleFor(dark);
      const text = mix(r.tint, fg, r.p);
      const low = Object.entries({ page: bg, hover: mix(fg, bg, 0.04) })
        .map(([where, under]) => ({ where, ratio: ratio(text, mix(fg, under, 0.05)) })).filter((x) => x.ratio < 4.5).map((x) => `${x.where}: ${x.ratio.toFixed(2)}`);
      expect(low).toEqual([]);
    });
  }
});
