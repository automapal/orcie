import { expect, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// #463: every sidebar theme, in light and dark, keeps its text at 4.5:1 or more (3:1 for large text). The loop runs over the
// theme picker's own list, so a new theme is checked the day it ships. Measured on what is drawn: each visible piece of text
// in the sidebar (rows, the selected row, tags, section heads, the add links, the footer), its colour with every opacity
// above it, over the backgrounds under it. Author: automapal-orcie-fe-3.

/** Waits until every CSS transition and animation on the page has finished (infinite ones, like a busy pulse, are left running). */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
}

type Low = { what: string; ratio: number; need: number };
async function lowContrast(page: Page): Promise<Low[]> {
  return page.evaluate(() => {
    type C = { r: number; g: number; b: number; a: number };
    const parse = (c: string): C | null => {
      const m = c.match(/rgba?\(([^)]+)\)/) ?? c.match(/color\(srgb ([^)]+)\)/); if (!m) return null;
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number); const k = c.startsWith("color(") ? 255 : 1;
      return { r: p[0]! * k, g: p[1]! * k, b: p[2]! * k, a: p[3] ?? 1 };
    };
    const over = (t: C, b: { r: number; g: number; b: number }) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a) });
    const lum = (c: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const out: { what: string; ratio: number; need: number }[] = [];
    const sidebar = document.querySelector(".sidebar"); if (!sidebar) return [{ what: "no sidebar", ratio: 0, need: 4.5 }];
    for (const el of Array.from(sidebar.querySelectorAll("*"))) {
      if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim())) continue;
      const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || s.visibility === "hidden" || el.closest("[aria-hidden=true], :disabled, [aria-disabled=true]")) continue;
      let opacity = 1; for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
      if (opacity < 0.05) continue; // shown on hover only; measured hovered elsewhere
      const layers: C[] = [];
      let gradient = false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const ns = getComputedStyle(n);
        if (ns.backgroundImage !== "none" && !ns.backgroundImage.startsWith("url")) { gradient = true; break; }
        const c = parse(ns.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      }
      if (gradient) continue;
      let bg = { r: 255, g: 255, b: 255 }; for (const l of layers.reverse()) bg = over(l, bg);
      const fg = parse(s.color); if (!fg) continue;
      const f = over({ ...fg, a: fg.a * opacity }, bg);
      const [hi, lo] = [lum(f), lum(bg)].sort((a, b) => b - a) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      const px = parseFloat(s.fontSize); const need = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < need) out.push({ what: `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}.${String(el.className).split(" ")[0]} "${(el.textContent ?? "").trim().slice(0, 24)}"`, ratio: Math.round(ratio * 100) / 100, need });
    }
    return out;
  });
}

test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  // Something in every part of the sidebar: a room, an external agent (its tag), and HR's own DM.
  const H = { [CSRF]: s.csrfToken };
  const agents = ((await (await request.get("/api/agents")).json()) as { agents: { name: string }[] }).agents;
  if (!agents.some((a) => a.name === "Theme check")) await request.post("/api/agents/external", { data: { name: "Theme check" }, headers: H });
  await request.post("/api/rooms", { data: { title: "theme-check", agentIds: ["echo"] }, headers: H });
  // An open request, so the Needs you count badge is in the sidebar (it was 3.89:1 in dark mode, seen only when one was open).
  const open = async () => ((await (await request.get("/api/requests")).json()) as { requests?: unknown[] }).requests?.length ?? 0;
  if (!(await open())) {
    const control = (route: string, body: unknown) => raw("POST", route, { authorization: `Bearer ${serviceToken()}` }, JSON.stringify(body));
    expect((await control("/api/test/script", { agentId: "echo", replies: [{ text: "asked", tools: [{ name: "ask_owner", args: { kind: "approval", title: "Theme check", action: "Look at the sidebar colours" } }] }] })).status).toBe(200);
    await request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: "theme check", clientMessageId: `theme-${Date.now()}` }, headers: H });
    await expect.poll(open, { timeout: 15_000, message: "the seeded request is open" }).toBeGreaterThan(0);
  }
});

for (const scheme of ["light", "dark"] as const) {
  test(`every sidebar theme's text has at least 4.5:1 contrast (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await expect(page.getByTestId("hire-top")).toBeVisible();
    await expect(page.getByTestId("needs-count")).toBeVisible();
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
      await settled(page); // the rows fade between themes: measure the colours they end on, not a frame of the fade
      for (const low of await lowContrast(page)) failures.push(`${theme}: ${low.what} ${low.ratio}:1 < ${low.need}`);
      // The sections' "+" shows on hover: hover each section head and measure it too.
      for (const id of ["new-room", "new-agent"]) {
        const plus = page.getByTestId(id);
        if (!(await plus.count())) continue;
        await plus.locator("xpath=..").hover();
        await settled(page);
        for (const low of await lowContrast(page)) if (low.what.includes(id)) failures.push(`${theme} (hovered): ${low.what} ${low.ratio}:1 < ${low.need}`);
      }
      await page.mouse.move(900, 400);
    }
    expect([...new Set(failures)]).toEqual([]);
  });
}
