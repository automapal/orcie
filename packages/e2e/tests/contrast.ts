import type { Locator } from "@playwright/test";

// WCAG contrast of an element's text against what it is drawn on: its colour (with its alpha and every ancestor's opacity) over
// the first opaque background up the tree, see-through layers blended in. A gradient background answers null. Shared by the
// a11y contrast specs (lead #463). Author: automapal-orcie-fe-3.
export async function contrastOf(el: Locator): Promise<{ ratio: number; large: boolean } | null> {
  return el.evaluate((node) => {
    type C = { r: number; g: number; b: number; a: number };
    // rgb()/rgba(), or color(srgb r g b / a) with 0-1 channels, which is how a color-mix() colour computes.
    const parse = (c: string): C | null => {
      const m = c.match(/rgba?\(([^)]+)\)/) ?? c.match(/color\(srgb ([^)]+)\)/); if (!m) return null;
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number); const k = c.startsWith("color(") ? 255 : 1;
      return { r: p[0]! * k, g: p[1]! * k, b: p[2]! * k, a: p[3] ?? 1 };
    };
    const over = (t: C, b: { r: number; g: number; b: number }) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a) });
    const lum = (c: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const layers: C[] = [];
    for (let n: Element | null = node; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage !== "none" && !s.backgroundImage.startsWith("url")) return null;
      const c = parse(s.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255 };
    for (const l of layers.reverse()) bg = over(l, bg);
    const s = getComputedStyle(node);
    let opacity = 1; for (let n: Element | null = node; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    const fg = parse(s.color)!; const f = over({ ...fg, a: fg.a * opacity }, bg);
    const [hi, lo] = [lum(f), lum(bg)].sort((a, b) => b - a) as [number, number];
    const px = parseFloat(s.fontSize);
    return { ratio: (hi + 0.05) / (lo + 0.05), large: px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700) };
  });
}
