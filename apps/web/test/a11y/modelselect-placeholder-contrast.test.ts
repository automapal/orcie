// Board #232 [automapal-orcie-fe-4]: the ModelSelect filter's placeholder ("Filter 14 models", "筛选 14 个模型") is 4.5:1 or
// better (WCAG 1.4.3) on the filter's own background (--bg), in light and dark. Without a rule, Chrome draws it in #757575,
// which is 3.9:1 on the dark --bg. The colours are read from styles.css, so a change to --muted or --bg is checked too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
type RGB = [number, number, number];
const hex = (s: string): RGB => { const h = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join("") : s.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB; };
const lum = (c: RGB) => { const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => p - q); return (y! + 0.05) / (x! + 0.05); };

function rootVar(scheme: "light" | "dark", name: string): string {
  const roots = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => ({ body: m[1]!, dark: /prefers-color-scheme:\s*dark[^{]*\{\s*$/.test(css.slice(Math.max(0, m.index! - 60), m.index!)) }));
  const found = roots.filter((r) => r.dark === (scheme === "dark")).map((r) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\\b`).exec(r.body)?.[1]).find(Boolean);
  if (!found) throw new Error(`no --${name} for ${scheme}`);
  return found;
}

describe("ModelSelect filter placeholder", () => {
  const rule = /\.model-filter::placeholder\s*\{([^}]*)\}/.exec(css)?.[1];
  const filter = /\.model-filter\s*\{([^}]*)\}/.exec(css)?.[1];

  it("has its own colour, at full opacity, on the --bg background", () => {
    expect(rule, ".model-filter::placeholder rule").toBeDefined();
    expect(rule!).toMatch(/color:\s*var\(--[\w-]+\)/);
    expect(rule!).toMatch(/opacity:\s*1\b/);
    expect(filter!).toMatch(/background:\s*var\(--bg\)/);
  });

  for (const scheme of ["light", "dark"] as const) {
    it(`is 4.5:1 or better in ${scheme}`, () => {
      const name = /color:\s*var\(--([\w-]+)\)/.exec(rule ?? "")?.[1];
      expect(name, "placeholder colour variable").toBeDefined();
      const r = ratio(hex(rootVar(scheme, name!)), hex(rootVar(scheme, "bg")));
      expect(r, `--${name} on --bg (${scheme})`).toBeGreaterThanOrEqual(4.5);
    });
  }
});
