import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #212 [automapal-orcie-frontend]: the Needs-you security notices by keyboard, at 1280 and 390, in English and 简体中文. Dismiss,
// Sign out and Allow each take their card away; focus then goes to the next card, the card before, the "signed out" line, and
// finally the Needs panel, never back to the top of the page. Escape on a card changes nothing. Each button says which notice it
// answers; nothing scrolls sideways. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus
// best practice). The notices and their actions are answered here, in their stated shapes.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  const row = e?.closest("[data-id]")?.getAttribute("data-id");
  return `${e?.dataset.testid ?? e?.tagName.toLowerCase()}${row ? "@" + row : ""}`;
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const PHONE = "phonesession0000000001";
const AT = "2026-12-22T10:00:00.000Z";

async function notices(page: Page) {
  let list: object[] = [
    { id: 11, type: "access.unusual_device", action: "vault_used", device: "Safari on iPhone", deviceId: PHONE, createdAt: AT },
    { id: 12, type: "browser.download", agentId: "echo", file: "report.pdf", createdAt: AT },
    { id: 13, type: "access.unusual_device", action: "invite_created", device: "Firefox on Linux", createdAt: AT },
  ];
  const drop = (id: number) => { list = list.filter((n) => (n as { id: number }).id !== id); };
  await page.route("**/api/notices", (r) => r.request().method() === "GET" ? r.fulfill({ json: { notices: list } }) : r.fallback());
  let failNext = true;
  await page.route("**/api/notices/*/dismiss", (r) => {
    const id = Number(r.request().url().split("/").at(-2));
    if (id === 13 && failNext) { failNext = false; return r.fulfill({ status: 500, json: { code: "internal" } }); }
    drop(id); return r.fulfill({ status: 204, body: "" });
  });
  await page.route(`**/api/sessions/${PHONE}/revoke`, (r) => r.fulfill({ status: 204, body: "" }));
  await page.route("**/api/agents/*/browser/downloads/clear", (r) => { drop(12); return r.fulfill({ json: {} }); });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test(`#212 security notices by keyboard, ${at}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await signInAsOwner(page.request);
    await notices(page);
    await page.goto("/needs");
    const cards = page.getByTestId("notice");
    await expect(cards).toHaveCount(3, { timeout: 20_000 });
    const section = page.getByTestId("notices");
    await expect(section).toHaveAccessibleName(zh ? "安全提醒" : "Security notices");
    const signOut = page.getByTestId("notice-sign-out");
    await expect(signOut).toBeVisible();
    await expect(signOut).toHaveAccessibleDescription(/Safari on iPhone/);
    await axeClean(page, `${at} three notices`);
    expect(await overflow(page), `${at} three notices`).toBeLessThanOrEqual(0);

    // A refusal stays on the card, tied to its buttons; focus stays put; Escape changes nothing.
    const third = page.locator('[data-testid="notice"][data-id="13"]');
    const dismiss13 = third.getByTestId("notice-dismiss");
    await dismiss13.focus(); await page.keyboard.press("Enter");
    await expect(third.getByTestId("notice-error")).toBeVisible();
    const why = (await third.getByTestId("notice-error").textContent())!.trim();
    await expect(dismiss13).toHaveAccessibleDescription(new RegExp(`Firefox on Linux.*${why.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    await expect.poll(() => focused(page)).toBe("notice-dismiss@13");
    await page.keyboard.press("Escape");
    await expect(cards).toHaveCount(3);
    await expect.poll(() => focused(page)).toBe("notice-dismiss@13");
    await axeClean(page, `${at} refusal`);
    expect(await overflow(page), `${at} refusal`).toBeLessThanOrEqual(0);

    // Sign out the first card: focus goes to the next card's first control.
    await signOut.focus(); await page.keyboard.press("Enter");
    await expect(cards).toHaveCount(2);
    await expect(page.getByTestId("notices-done")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("notice-allow@12");
    // Allow the download (now first): focus goes to the next card.
    await page.keyboard.press("Enter");
    await expect(cards).toHaveCount(1);
    await expect.poll(() => focused(page)).toBe("notice-dismiss@13");
    // Dismiss the last: a new answer clears the "signed out" line, the section goes, and focus lands on the Needs page's empty line.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("notices")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("needs-empty");
    await axeClean(page, `${at} all answered`);
    expect(await overflow(page), `${at} all answered`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`notices-${w}${zh ? "-zh" : ""}.png`) });
  });
}
