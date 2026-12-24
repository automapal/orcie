import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Commander (2026-12-15): a UI pass on Hire and the agent Profile at 390, the same treatment as Settings.
type Agent = { id: string; name: string; dmId: string; role: string };
const agents = async (page: Page) => ((await (await page.request.get("/api/agents")).json()) as { agents: Agent[] }).agents;

/** Visible elements that stick out past the right edge, or small tap targets, inside `root`. */
async function audit(page: Page, root: string) {
  return page.evaluate((sel) => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    const r = document.querySelector(sel);
    if (!r) return ["missing " + sel];
    for (const el of Array.from(r.querySelectorAll<HTMLElement>("*"))) {
      const tap = el.matches("input[type=checkbox], input[type=radio]") ? (el.closest("label") ?? el) : el;
      const b = el.getBoundingClientRect();
      const t = tap.getBoundingClientRect();
      if (b.width === 0 || b.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
      const id = `${el.tagName.toLowerCase()}${el.dataset["testid"] ? "[" + el.dataset["testid"] + "]" : ""}.${el.className}`.slice(0, 80);
      if (b.right > vw + 0.5) out.push(`overflow ${id} right=${Math.round(b.right)}`);
      if (el.matches("button, select, input:not([type=hidden]), summary, a[href]") && t.height < 40) out.push(`small ${id} ${Math.round(t.width)}x${Math.round(t.height)}`);
    }
    if (document.documentElement.scrollWidth > vw) out.push(`page scrolls sideways ${document.documentElement.scrollWidth}`);
    return out;
  }, root);
}

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test(`Hire and Profile at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.goto("/");
    await page.getByTestId("hire-top").click();
    await expect(page.getByTestId("hire-form")).toBeVisible();
    // Polled, not one look after a fixed wait: under three niced shards the layout can settle later (#232).
    if (width < 700) await expect.poll(() => audit(page, "[data-testid=hire-plan]")).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`hire-${width}.png`), fullPage: true });
    const plan = page.getByTestId("hire-plan");
    await plan.evaluate((e) => { e.scrollTop = e.scrollHeight; });
    await page.screenshot({ path: test.info().outputPath(`hire-${width}-end.png`) });
    const echo = (await agents(page)).find((a) => a.id === "echo")!;
    await page.goto(`/c/${echo.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.screenshot({ path: test.info().outputPath(`menu-${width}.png`) });
    await page.keyboard.press("Escape");
    await page.getByTestId("edit-profile").click();
    await expect(page.getByTestId("profile-form")).toBeVisible();
    if (width < 700) {
      await expect.poll(() => audit(page, "[data-testid=profile-form]")).toEqual([]);
      // Save is in reach at the top of a long form, and the title has a way back.
      await expect(page.getByTestId("profile-save")).toBeInViewport();
      await expect(page.getByTestId("profile-form").getByTestId("back")).toBeVisible();
    } else await expect(page.getByTestId("profile-form").getByTestId("back")).toBeHidden();
    await page.screenshot({ path: test.info().outputPath(`profile-${width}.png`) });
    await page.getByTestId("profile-role").fill("Copywriter");
    for (let i = 1; i <= 4; i++) {
      await page.mouse.wheel(0, height - 120);
      await page.waitForTimeout(200);
      await page.screenshot({ path: test.info().outputPath(`profile-${width}-${i}.png`) });
    }
    if (width < 700) {
      await page.getByTestId("profile-form").getByTestId("back").click();
      await expect(page.getByTestId("profile-form")).toBeHidden();
      await expect(page.getByTestId("edit-profile")).toBeVisible();
    }
  });
}
