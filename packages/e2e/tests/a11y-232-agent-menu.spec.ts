import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Board #232 AgentMenu a11y pass [automapal-orcie-fe-4], en + zh-CN at 1280 and 390. Opening the menu left focus on its button
// and the arrows did nothing; the restart note's status was mounted with its text in it (often not said), and dismissing the
// banner dropped focus to <body>. Now focus goes to the first item, the arrows / Home / End move, Escape returns to the button,
// the note comes into an always-mounted status, and dismiss puts focus back on the menu button. Set ORCIE_AXE_JS to an
// axe.min.js to run the axe scan too (the repo has no axe). Focus checks poll: Escape hands focus back on useReturnFocus's
// 0ms timer, so a plain read right after the key can still see the menu's item or <body>.

const LANGS = [["en", (n: string) => `${n} was restarted.`], ["zh-CN", (n: string) => n]] as const;
const SIZES = [[1280, 800], [390, 844]] as const;
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el && el !== document.body ? (el.getAttribute("data-testid") ?? el.tagName.toLowerCase()) : "body";
});
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function axe(page: Page, include: string): Promise<string[]> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path) return [];
  await page.route("**/__axe232m.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  await page.addScriptTag({ url: "/__axe232m.js" });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: unknown[] }> }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
  }, include);
}

for (const [lang, restarted] of LANGS) for (const [w, h] of SIZES) {
  test(`agent menu by keyboard, its note and dismiss (${lang}, ${w})`, async ({ page }) => {
    const session = await signInAsOwner(page.request);
    const name = `Kb${letters()}`;
    const made = await page.request.post("/api/agents", { headers: { [CSRF]: session.csrfToken }, data: { name, providerId: "fake" } });
    expect(made.status()).toBe(201);
    const agent = (await made.json()) as { id: string; dmId: string };
    await setLang(page, lang);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/c/${agent.dmId}`);

    const button = page.getByTestId("agent-menu");
    await button.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toHaveAttribute("data-placed", "true");
    const ids = await menu.locator("[role^=menuitem]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    await expect.poll(() => focused(page)).toBe(ids[0]);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => focused(page)).toBe(ids[1]);
    await page.keyboard.press("End");
    await expect.poll(() => focused(page)).toBe(ids.at(-1));
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => focused(page)).toBe(ids[0]);
    expect(await axe(page, "[role=menu]")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("agent-menu");

    await page.keyboard.press("Enter");
    await expect(menu).toHaveAttribute("data-placed", "true");
    await page.getByTestId("menu-restart").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("header-banner-live")).toContainText(restarted(name));
    await expect(page.getByTestId("agent-menu-note")).toContainText(restarted(name));
    expect(await axe(page, "[data-testid=header-banner]")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.getByTestId("header-banner-close").click();
    await expect(page.getByTestId("header-banner")).toHaveCount(0);
    await expect(page.getByTestId("header-banner-live")).toHaveText("");
    await expect.poll(() => focused(page)).toBe("agent-menu");
  });
}
