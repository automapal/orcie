import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #232 [automapal-orcie-fe-4]: the agent's Limits and Resources dialogs at 1280 and 390, in English and 简体中文: where focus goes
// when each opens, after a value that won't do, a refused save, a save that goes through, Pause, the disk size, and Escape (back
// to Manage). The limits and the disk are mocked so every state shows (the e2e server turns limits off and has no disks).
// If ORCIE_AXE names an axe.min.js file, each step is checked with axe (WCAG 2.2 AA plus best practice) and must have 0 violations.
// A stuck action fails on its own step, with its name, instead of as the whole test timing out [automapal-orcie-be-2].
test.use({ bypassCSP: true, actionTimeout: 15_000 });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName.toLowerCase());
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The ids the focused control points at for its description, as text. */
const described = (page: Page) => page.evaluate(() => (document.activeElement?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? `missing #${id}`).join(" | "));

/** Opens Manage and picks an item. Under load the first click can land while the header is still settling (the button is
 * re-rendered as the agent list arrives), and the menu never opens: a bare click on the item then waited out the whole
 * test (1 min, nightly on 974cd5be). This waits on the menu's own state instead and clicks Manage again only while the
 * item is not there [automapal-orcie-be-2]. */
async function openFromMenu(page: Page, item: "menu-limits" | "menu-resources") {
  const entry = page.getByTestId(item);
  await expect(async () => {
    if (!(await entry.isVisible())) await page.getByTestId("agent-menu").click({ timeout: 5_000 });
    await expect(entry).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await entry.click();
}

async function mockLimits(page: Page) {
  let v = { agentId: "echo", autonomy: "off", paused: false, dailyTokens: null as number | null, dailyActions: null as number | null,
    effectiveDailyTokens: 2_000_000, effectiveDailyActions: 500, usedTokens: 123_456, usedActions: 42, resetsAt: new Date(Date.now() + 5 * 3600_000).toISOString() };
  let puts = 0;
  await page.route("**/api/agents/echo/limits", async (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: v });
    puts += 1;
    await new Promise((x) => setTimeout(x, 150));
    if (puts === 1) return r.fulfill({ status: 400, json: { error: "bad limits", code: "bad_limits" } });
    v = { ...v, ...(r.request().postDataJSON() as object) };
    return r.fulfill({ json: v });
  });
  await page.route(/\/api\/agents\/echo\/(pause|resume)$/, async (r) => {
    await new Promise((x) => setTimeout(x, 150));
    v = { ...v, paused: r.request().url().endsWith("/pause") };
    return r.fulfill({ json: v });
  });
}
async function mockDisk(page: Page) {
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { agents: { id: string; resources: object }[] };
    for (const a of body.agents) if (a.id === "echo") a.resources = { ...a.resources, diskGb: 20, diskUsedGb: 12.4, browserDiskGb: 2 };
    await route.fulfill({ response: res, json: body });
  });
  // Every save is refused here, so nothing changes on the server: the dialog's own answer to a refusal is what is checked.
  await page.route("**/api/agents/echo/resources", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await new Promise((x) => setTimeout(x, 150));
    await route.fulfill({ status: 503, json: { error: "docker is not answering" } });
  });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const tag = `${w}${zh ? " zh-CN" : ""}`;
  const setup = async (page: Page) => {
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await signInAsOwner(page.request);
  };
  const step = async (page: Page, label: string) => {
    await axeClean(page, `${tag}: ${label}`);
    expect(await overflow(page), `${tag}: ${label} overflow`).toBeLessThanOrEqual(0);
  };

  test(`Limits dialog a11y at ${tag}`, async ({ page }) => {
    await setup(page);
    await mockLimits(page);
    await page.goto("/c/dm-echo");
    await openFromMenu(page, "menu-limits");
    const dlg = page.getByTestId("limits-dialog");
    await expect(dlg.getByTestId("limits-tokens-bar")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("limits-pause");
    await step(page, "open");

    // A value that won't do: the field says so, and points at the reason.
    await dlg.getByTestId("limits-tokens").fill("12abc");
    await expect(dlg.getByTestId("limits-invalid")).toBeVisible();
    await expect(dlg.getByTestId("limits-tokens")).toHaveAttribute("aria-invalid", "true");
    expect(await described(page)).toContain(await dlg.getByTestId("limits-invalid").textContent());
    await expect(dlg.getByTestId("limits-actions")).toHaveAttribute("aria-invalid", "false");
    await step(page, "invalid");

    // A refused save: the alert shows and focus stays on Save.
    await dlg.getByTestId("limits-tokens").fill("500000");
    await expect(dlg.getByTestId("limits-invalid")).toHaveCount(0);
    expect(await described(page)).not.toContain("missing");
    await dlg.getByTestId("limits-save").click();
    await expect(dlg.getByTestId("limits-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("limits-save");
    await step(page, "refused save");

    // A save that goes through: Save has nothing left to do, so focus goes to the first limit.
    await page.keyboard.press("Enter");
    await expect(dlg.getByTestId("limits-saved")).toBeVisible();
    await expect(dlg.getByTestId("limits-error")).toHaveCount(0);
    await expect(dlg.getByTestId("limits-save")).toBeDisabled();
    await expect.poll(() => focused(page)).toBe("limits-tokens");
    await step(page, "saved");

    // Pause and Resume keep focus on the button, which now says the other thing.
    const pauseText = await dlg.getByTestId("limits-pause").textContent();
    await dlg.getByTestId("limits-pause").focus();
    await page.keyboard.press("Enter");
    await expect(dlg.getByTestId("limits-pause")).not.toHaveText(pauseText ?? "");
    await expect.poll(() => focused(page)).toBe("limits-pause");
    await expect(dlg.getByTestId("limits-saved")).toBeVisible();
    await step(page, "paused");
    await page.keyboard.press("Enter");
    await expect(dlg.getByTestId("limits-pause")).toHaveText(pauseText ?? "");
    await expect.poll(() => focused(page)).toBe("limits-pause");

    // Tab stays inside the dialog.
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="limits-dialog"]')), `${tag}: tab ${i}`).toBe(true);
    }

    // Escape closes it and focus goes back to Manage.
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("agent-menu");
    await step(page, "closed");

    // Close does the same.
    await openFromMenu(page, "menu-limits");
    await expect.poll(() => focused(page)).toBe("limits-pause");
    await dlg.getByTestId("limits-close").click();
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("agent-menu");
  });

  test(`Resources dialog a11y at ${tag}`, async ({ page }) => {
    await setup(page);
    await mockDisk(page);
    await page.goto("/c/dm-echo");
    await openFromMenu(page, "menu-resources");
    const dlg = page.getByTestId("resources-dialog");
    await expect(dlg.getByTestId("resources-host")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("resources-model");
    await step(page, "open");

    // A CPU count the host can't give: the field says so, and points at the reason.
    const cpus = dlg.getByTestId("resources-cpus");
    const presets = dlg.getByTestId("resources-preset");
    const other = (await presets.evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-pressed")))).indexOf("false");
    expect(other, `${tag}: a preset that isn't the current size`).toBeGreaterThanOrEqual(0);
    const max = Number(await cpus.getAttribute("max"));
    await cpus.fill(String(max + 1));
    await expect(dlg.getByTestId("resources-invalid")).toBeVisible();
    await expect(cpus).toHaveAttribute("aria-invalid", "true");
    expect(await described(page)).toContain(await dlg.getByTestId("resources-invalid").textContent());
    await expect(dlg.getByTestId("resources-memory")).toHaveAttribute("aria-invalid", "false");
    await step(page, "invalid");

    // A preset puts it right; a refused save shows the alert and focus stays on Save.
    await presets.nth(other).click();
    await expect(dlg.getByTestId("resources-invalid")).toHaveCount(0);
    await expect(cpus).toHaveAttribute("aria-invalid", "false");
    await dlg.getByTestId("resources-save").focus();
    await page.keyboard.press("Enter");
    await expect(dlg.getByTestId("resources-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("resources-save");
    await step(page, "refused save");

    // The disk sizes are one radio group: one Tab stop, arrow keys move and pick, a size too small for what's used is skipped.
    await dlg.getByTestId("resources-disk-20").focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => focused(page)).toBe("resources-disk-40");
    await expect(dlg.getByTestId("resources-disk-40")).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => [...document.querySelectorAll('[data-testid="resources-disk"] [role="radio"]')]
      .filter((e) => (e as HTMLElement).tabIndex >= 0).map((e) => (e as HTMLElement).dataset.testid))).toEqual(["resources-disk-40"]);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => focused(page)).toBe("resources-disk-20");
    // 10 GB won't hold what's used, so Left again wraps past it to the end.
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => focused(page)).toBe("resources-disk-40");
    await page.keyboard.press("Tab");
    await expect.poll(() => focused(page)).toBe("resources-disk-save");
    await page.keyboard.press("Enter");
    await expect(dlg.getByTestId("resources-disk-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("resources-disk-save");
    await step(page, "refused disk");

    // Tab stays inside the dialog.
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="resources-dialog"]')), `${tag}: tab ${i}`).toBe(true);
    }

    // Escape closes it and focus goes back to Manage.
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("agent-menu");
    await step(page, "closed");

    // Cancel does the same.
    await openFromMenu(page, "menu-resources");
    await expect.poll(() => focused(page)).toBe("resources-model");
    await dlg.getByTestId("resources-cancel").click();
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("agent-menu");
  });
}
