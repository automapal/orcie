// Board #232 [automapal-orcie-fe-4]: every author-name colour in MessageItem (.post-author.name-hue-N) is 4.5:1 or better
// (WCAG 1.4.3) in light and dark, on the page background, on a hovered row (4% --fg) and on a focused row (22% #f2c744).
// The colours are read from styles.css, so a new or changed hue is checked too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hueOf } from "../../src/Avatar";

const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
type RGB = [number, number, number];

function hsl(h: number, s: number, l: number): RGB {
  const a = s * Math.min(l, 1 - l), f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}
const hex = (s: string): RGB => { const h = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join("") : s.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB; };
const mix = (a: RGB, b: RGB, p: number): RGB => a.map((x, i) => x * p + b[i]! * (1 - p)) as RGB;
const lum = (c: RGB) => { const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => p - q); return (y! + 0.05) / (x! + 0.05); };

function rootVar(scheme: "light" | "dark", name: string): string {
  const roots = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => ({ body: m[1]!, dark: /prefers-color-scheme:\s*dark[^{]*\{\s*$/.test(css.slice(Math.max(0, m.index! - 60), m.index!)) }));
  const found = roots.filter((r) => r.dark === (scheme === "dark")).map((r) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\\b`).exec(r.body)?.[1]).find(Boolean);
  if (!found) throw new Error(`no --${name} for ${scheme}`);
  return found;
}

const hues = [...css.matchAll(/\.name-hue-(\d+)\s*\{([^}]*)\}/g)].map((m) => ({
  n: Number(m[1]), h: Number(/--h:\s*(\d+)/.exec(m[2]!)![1]), nl: /--nl:\s*(\d+)%/.exec(m[2]!)?.[1], nd: /--nd:\s*(\d+)%/.exec(m[2]!)?.[1],
}));
const light = /\.post-author\[class\*="name-hue-"\]\s*\{\s*color:\s*hsl\(var\(--h\)\s*(\d+)%\s*var\(--nl,\s*(\d+)%\)\)/.exec(css);
const dark = /prefers-color-scheme:\s*dark\)\s*\{\s*\.post-author\[class\*="name-hue-"\]\s*\{\s*color:\s*hsl\(var\(--h\)\s*(\d+)%\s*var\(--nd,\s*(\d+)%\)\)/.exec(css);

describe("author-name colours", () => {
  it("reads every hue that hueOf can give, and both colour rules", () => {
    const used = new Set(Array.from({ length: 500 }, (_, i) => hueOf(`name ${i}`)));
    expect(hues.map((x) => x.n).sort((a, b) => a - b)).toEqual([...used].sort((a, b) => a - b));
    expect(light, "light rule").not.toBeNull();
    expect(dark, "dark rule").not.toBeNull();
  });

  for (const scheme of ["light", "dark"] as const) {
    it(`each is 4.5:1 or better in ${scheme} on the page, a hovered row and a focused row`, () => {
      const bg = hex(rootVar(scheme, "bg")), fg = hex(rootVar(scheme, "fg"));
      const backs = { page: bg, hover: mix(fg, bg, 0.04), focused: mix(hex("#f2c744"), bg, 0.22) };
      const low: string[] = [];
      for (const x of hues) {
        const s = Number((scheme === "light" ? light : dark)![1]) / 100;
        const l = Number(scheme === "light" ? x.nl ?? light![2] : x.nd ?? dark![2]) / 100;
        for (const [where, b] of Object.entries(backs)) {
          const r = ratio(hsl(x.h, s, l), b);
          if (r < 4.5) low.push(`name-hue-${x.n} on ${where}: ${r.toFixed(2)}`);
        }
      }
      expect(low).toEqual([]);
    });
  }
});
