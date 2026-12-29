// #1661 slice 3 [automapal-orcie-fe-2]: Settings → External connections (docs/design/d1661-external-registry.md §5) at 1280 and
// 390 px in en and zh-CN, keyboard only. GET /api/external/devices is stubbed with the contract's item shape until the server
// part lands. One row per device (name, agent, version with the "Update available" badge, online/offline with the reason, last
// seen); a row opens to its sessions; "Show more" sends the opaque cursor and focus lands on the first new row. Nothing scrolls
// sideways, and axe (when ORCIE_AXE points at axe.min.js) finds nothing.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const dev = (o: Record<string, unknown>) => ({ name: "Build box", agentId: "agent_ext_1", agentName: "Codex helper", clientVersion: "1.4.0", updateAvailable: false,
  state: "online", lastSeenAt: ago(0), firstSeenAt: ago(86_400_000), adapters: [{ name: "codex", output: "text" }], sessions: [], ...o });
const PAGE1 = { items: [
  dev({ deviceId: "dev_a", name: "Build box with a rather long device name that must wrap at 390", updateAvailable: true, sessions: [
    { conversationId: "conv_1", conversationTitle: "Release notes for the winter build", adapter: "codex", lastClaimAt: ago(7_200_000) },
    { conversationId: "conv_2", conversationTitle: "", adapter: "claude", lastClaimAt: null },
  ] }),
  dev({ deviceId: "dev_b", name: "Laptop", state: "offline", offlineReason: "upgrade_required", updateAvailable: true, lastSeenAt: ago(3 * 3_600_000) }),
], nextCursor: "c2" };
const PAGE2 = { items: [dev({ deviceId: "dev_c", name: "", clientVersion: "", state: "offline", offlineReason: "token_revoked", lastSeenAt: ago(30 * 3_600_000) })] };

const srv = ownServer("a11y-1661");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const lang of ["en", "zh-CN"] as const) for (const width of [1280, 390]) test(`external connections by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(90_000);
  const { cookies } = await srv.owner();
  const asked: string[] = [];
  await page.route("**/api/external/devices*", (r: Route) => {
    const u = new URL(r.request().url());
    asked.push(u.search);
    return r.fulfill({ json: u.searchParams.get("cursor") === "c2" ? PAGE2 : PAGE1 });
  });
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/external`);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.getByTestId("external-devices-list")).toBeVisible();
  const rows = page.getByTestId("external-device");
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("external-device-update")).toHaveCount(2);
  await expect(rows.nth(1).getByTestId("external-device-state")).toHaveText(lang === "en" ? "Offline: upgrade required" : /离线/);
  await expect(rows.nth(0).getByTestId("external-device-state")).toHaveText(lang === "en" ? "Online" : "在线");
  // No action buttons: the only buttons in the section are the session toggles and Show more.
  const ids = await page.getByTestId("external-devices").getByRole("button").evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.testid));
  expect(ids).toEqual(["external-device-toggle", "external-device-toggle", "external-devices-more"]);
  await check(page, `${lang} ${width} list`);

  const toggle = rows.nth(0).getByTestId("external-device-toggle");
  await toggle.focus(); await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(rows.nth(0).getByTestId("external-session")).toHaveCount(2);
  expect(await focusedId(page)).toBe("external-device-toggle");
  await check(page, `${lang} ${width} sessions`);

  await page.getByTestId("external-devices-more").focus(); await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(3);
  expect(asked).toEqual(["", "?cursor=c2"]);
  await expect.poll(() => page.evaluate(() => (document.activeElement?.closest("[data-testid=external-device]") as HTMLElement | null)?.dataset.id)).toBe("dev_c");
  await expect(page.getByTestId("external-devices-more")).toHaveCount(0);
  await expect(rows.nth(2).getByTestId("external-device-version")).toHaveText(lang === "en" ? "Unregistered client" : /.+/);
  await page.keyboard.press("Enter");
  await expect(rows.nth(2).getByTestId("external-device-sessions-none")).toBeVisible();
  await check(page, `${lang} ${width} page 2`);
});
