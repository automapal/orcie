import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// Board #232 a11y pass on OrgTreeList, in the Create a room agent picker: en and zh-CN, at 390 and 1280 px. Real agents with a
// manager chain on their own server. Each manager's fold is a disclosure button: Enter and Space flip aria-expanded and hide or
// show the reports, and keyboard focus stays on the button. Its name says how many reports it hides or shows, in the page's
// language. It is at least 44 px tall at 390, and the page does not scroll sideways. When ORCIE_AXE points at axe.min.js, each
// state also gets an axe-core run (WCAG 2.0/2.1/2.2 A/AA + best-practice) that must find nothing. [automapal-orcie-fe-4]

test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const srv = ownServer("fe4-org-tree-a11y");
// One manager chain for all four runs: the server rate-limits new agents, and folds live in each test's own browser.
const tag = "Org";
let lead = "", ann = "";
test.beforeAll(async () => {
  await srv.setup();
  const { request, csrf } = await srv.owner();
  const headers = { [CSRF]: csrf };
  const make = async (name: string, manager = "") => {
    const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
    expect(r.status(), name).toBe(201);
    const id = ((await r.json()) as { id: string }).id;
    if (manager) expect((await request.patch(`/api/agents/${id}`, { data: { org: { manager } }, headers })).status()).toBe(200);
    return id;
  };
  lead = await make(`Lead${tag}`);
  ann = await make(`Ann${tag}`, lead);
  await make(`Kit${tag}`, ann);
  await make(`Bo${tag}`, lead);
});
test.afterAll(async () => { await srv.teardown(); });

async function check(page: Page, label: string): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(width, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(found, `${label}: axe`).toEqual([]);
}

const NAMES = {
  en: { hide: (n: number, who: string) => `Hide the ${n} agents under ${who}`, show: (n: number, who: string) => `Show the ${n} agents under ${who}` },
  "zh-CN": { hide: (n: number, who: string) => `隐藏 ${who} 下的 ${n} 个智能体`, show: (n: number, who: string) => `显示 ${who} 下的 ${n} 个智能体` },
} as const;

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280] as const) {
  test(`org tree folds by keyboard in the room picker (${locale}, ${width} px)`, async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width, height: 844 });
    if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await page.goto(`${srv.base()}/`);
    const plus = page.getByTestId("new-room");
    await plus.focus();
    await plus.press("Enter");
    await expect(page.getByTestId("room-title")).toBeFocused();

    const form = page.locator("form.create-form");
    const mine = async () => (await form.locator(".org-tree-list > li").evaluateAll((lis) =>
      lis.map((li) => `${(li as HTMLElement).dataset["depth"]}:${li.querySelector(".tree-item .grow")!.textContent!.trim()}`)))
      .filter((s) => s.includes(tag));
    await expect.poll(mine).toEqual([`0:Lead${tag}`, `1:Ann${tag}`, `2:Kit${tag}`, `1:Bo${tag}`]);
    const toggle = form.locator(`[data-testid="org-toggle"][data-agent="${lead}"]`);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAttribute("aria-label", NAMES[locale].hide(3, `Lead${tag}`));
    const box = (await toggle.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(width < 700 ? 44 : 24);
    await check(page, "open");

    // Enter folds: the reports go, focus stays on the toggle, and its name now offers to show them.
    await toggle.focus();
    await toggle.press("Enter");
    await expect.poll(mine).toEqual([`0:Lead${tag}`]);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAttribute("aria-label", NAMES[locale].show(3, `Lead${tag}`));
    await check(page, "folded");

    // Space opens again, focus still on the toggle; a nested fold works the same way.
    await toggle.press(" ");
    await expect.poll(mine).toEqual([`0:Lead${tag}`, `1:Ann${tag}`, `2:Kit${tag}`, `1:Bo${tag}`]);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const inner = form.locator(`[data-testid="org-toggle"][data-agent="${ann}"]`);
    await inner.focus();
    await inner.press("Enter");
    await expect.poll(mine).toEqual([`0:Lead${tag}`, `1:Ann${tag}`, `1:Bo${tag}`]);
    await expect(inner).toBeFocused();
    await expect(inner).toHaveAttribute("aria-label", locale === "en" ? `Show the 1 agent under Ann${tag}` : `显示 Ann${tag} 下的 1 个智能体`);

    // Tab from the fold goes to that row's own checkbox, so the fold sits in reading order.
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "")).toBe(`Ann${tag}`);
    await check(page, "nested fold");
  });
}
