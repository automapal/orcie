import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #463 a11y: every control's keyboard focus ring reads at 3:1 or more against what it sits on (WCAG 1.4.11 Non-text Contrast,
// 2.4.11 Focus Not Obscured). Checked on the main screens in light and dark, and on the sidebar in every theme, since a theme
// changes the colours it draws on. What was wrong on main: buttons and selects with no style of their own drew a 55% accent
// fade (2.5:1 on white); the sidebar's rings used the light accent on its dark bar (1.3:1 monument, 2.0:1 forest, 2.5:1
// aubergine); the sidebar search kept the browser's 1px dark outline; the message box had no focus mark of its own beyond
// its border turning accent. Author: automapal-orcie-fe-3.

let agentDm = "";

// One shared external agent (cheap, and reused across runs so a rerun doesn't spend a hire).
test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const NAME = "Focus ring check agent";
  const list = async () => ((await (await request.get("/api/agents")).json()) as { agents: { name: string; dmId: string }[] }).agents;
  const found = (await list()).find((a) => a.name === NAME);
  if (found) { agentDm = found.dmId; return; }
  const res = await request.post("/api/agents/external", { data: { name: NAME }, headers: { [CSRF]: s.csrfToken } });
  expect(res.status(), await res.text()).toBe(201);
  agentDm = ((await res.json()) as { agent: { dmId: string } }).agent.dmId;
});

/** Every control inside `scope` (the main column or the sidebar) whose focus ring is under 3:1 against what is around it. */
async function lowRings(page: Page, scope: "main" | "sidebar"): Promise<string[]> {
  return page.evaluate((scope) => {
    type C = { r: number; g: number; b: number; a: number };
    // rgb()/rgba(), or color(srgb r g b / a) with 0-1 channels, which is how a color-mix() colour computes.
    const parse = (c: string): C | null => {
      const m = c.match(/rgba?\(([^)]+)\)/) ?? c.match(/color\(srgb ([^)]+)\)/); if (!m) return null;
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number); const k = c.startsWith("color(") ? 255 : 1;
      return { r: p[0]! * k, g: p[1]! * k, b: p[2]! * k, a: p[3] ?? 1 };
    };
    const over = (t: C, b: { r: number; g: number; b: number }) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a) });
    const lum = (c: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    /** The colour drawn under `el`'s edge: the first opaque background up the tree, see-through layers blended in; null on a gradient. */
    const bgOf = (el: Element | null): { r: number; g: number; b: number } | null => {
      const layers: C[] = [];
      for (let n = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.backgroundImage !== "none" && !s.backgroundImage.startsWith("url")) return null;
        const c = parse(s.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      }
      let bg = { r: 255, g: 255, b: 255 };
      for (const l of layers.reverse()) bg = over(l, bg);
      return bg;
    };
    const root = scope === "sidebar" ? document.querySelector(".sidebar") : document.body;
    if (!root) return ["(no sidebar)"];
    const out: string[] = [];
    const label = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24)}"`;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("button, a[href], input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex='-1'])"))) {
      if (scope === "main" && el.closest(".sidebar")) continue;
      if ((el as HTMLButtonElement).disabled || el.closest("[hidden], [inert], [aria-hidden=true]")) continue;
      const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || st.visibility === "hidden" || st.display === "none") continue;
      // Keyboard focus, so :focus-visible rules apply (a click would leave a mouse-focused control without a ring on purpose).
      el.focus({ focusVisible: true } as FocusOptions);
      const s = getComputedStyle(el);
      let ring: C | null = null, around: { r: number; g: number; b: number } | null = null, drew = "";
      if (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) {
        const off = parseFloat(s.outlineOffset) || 0;
        ring = parse(s.outlineColor);
        // A positive offset draws the ring outside the control, over its parent; a negative one inside it, over its own fill.
        around = off >= 0 ? bgOf(el.parentElement) : bgOf(el);
        drew = `outline ${s.outlineWidth} ${s.outlineColor} offset ${off}`;
      } else if (s.boxShadow && s.boxShadow !== "none") {
        const c = s.boxShadow.match(/rgba?\([^)]+\)|color\(srgb [^)]+\)/);
        ring = c ? parse(c[0]) : null;
        around = bgOf(el.parentElement);
        drew = `box-shadow ${s.boxShadow.slice(0, 50)}`;
      }
      if (!ring || !around) { out.push(`${label(el)}: no focus ring of its own`); continue; }
      const shown = over(ring, around);
      const [hi, lo] = [lum(shown), lum(around)].sort((a, b) => b - a) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      if (ratio < 3) out.push(`${label(el)}: ${Math.round(ratio * 100) / 100}:1 (${drew})`);
    }
    return out;
  }, scope);
}

const SCREENS = ["/", "/settings", "/people", "/org", "/tasks", "/audit", "/reminders", "/needs", "/passwords"];

for (const scheme of ["light", "dark"] as const) {
  test(`focus rings on the main screens have at least 3:1 contrast (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 800 });
    const failures: string[] = [];
    for (const path of [...SCREENS, `/c/${agentDm}`]) {
      await page.goto(path);
      await expect(page.locator("#root > *").first()).toBeVisible();
      await page.waitForLoadState("load");
      await page.waitForTimeout(700); // the page's own start-up calls
      await page.keyboard.press("Tab"); // keyboard modality, so :focus-visible rules match
      for (const f of await lowRings(page, "main")) failures.push(`${path}: ${f}`);
    }
    expect([...new Set(failures)]).toEqual([]);
  });

  test(`focus rings in the sidebar have at least 3:1 contrast in every theme (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.getByTestId("hire-top")).toBeVisible();
    // The picker's own buttons, so a theme added later is checked too.
    await page.getByTestId("tools-more").click();
    const options = page.getByTestId("more-theme-option");
    const names = await options.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
    expect(names.length, "the theme list").toBeGreaterThanOrEqual(8);
    await page.keyboard.press("Escape");
    const failures: string[] = [];
    for (const [i, theme] of names.entries()) {
      await page.getByTestId("tools-more").click();
      await options.nth(i).click();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("tools-more-menu")).toHaveCount(0);
      await page.keyboard.press("Tab");
      for (const f of await lowRings(page, "sidebar")) failures.push(`${theme}: ${f}`);
    }
    expect([...new Set(failures)]).toEqual([]);
  });
}
