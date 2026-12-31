// #1794 slice 5a [automapal-orcie-fe-2] (docs/design/d1794-channel-files.md §2, §4.2, §9): a binding's Files panel on the Channels
// page, at 1280 and 390 px in en and zh-CN, by keyboard. The plugin and channel routes are mocked in the slice 2 shape (PATCH body
// `{files: {in, out, maxBytes, letIn}}`). Focus starts on Files from the group; a cap over the entry's maxBytes is refused in place; Files to the group asks
// first; Save sends only what changed. Nothing scrolls sideways, every control is at least 40 px tall at 390 px, and axe (ORCIE_AXE)
// finds nothing at each step.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const MB = 1024 * 1024;
const B1 = "1".repeat(32);
const SCOPE = '[data-testid="plugins-channel-files-form"]';
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, width: number, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (width === 390) {
    // Tap targets: the label a switch or radio sits in, or the button, is at least 40 px tall.
    const small = await page.locator(SCOPE).evaluate((f) => [...f.querySelectorAll<HTMLElement>("button, input")].map((e) => {
      const t = e.matches("input[type=checkbox], input[type=radio]") ? (e.closest("label") ?? e) : e;
      return { id: e.dataset.testid ?? e.tagName, h: Math.round(t.getBoundingClientRect().height) };
    }).filter((x) => x.h < 40));
    expect(small, `${label}: tap targets under 40 px`).toEqual([]);
  }
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ include: [[sel]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  }, SCOPE);
  expect(v, `${label}: axe`).toEqual([]);
}
const srv = ownServer("fe2-1794f");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`channel files by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(45_000);
  const tag = `${lang} ${width}`;
  const { request, csrf, cookies } = await srv.owner();
  const made = await request.post(`${srv.base()}/api/rooms`, { data: { title: `Files ${tag}`, agentIds: ["echo"] }, headers: { "x-csrf-token": csrf } });
  expect(made.ok(), "room made").toBe(true);
  const roomId = ((await made.json()) as { id: string }).id;
  const plugin = { id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Example", badge: "verified", state: "running", signInOnly: 0,
    grants: { ports: { channels: [{ id: "team", label: "Team chat", files: { in: true, out: true, maxBytes: 20 * MB } }] }, net: [], secrets: [], people: [] }, slots: [] };
  let files = { in: true, out: false, maxBytes: 10 * MB, letIn: [] as string[] };
  const bind = () => ({ bindingId: B1, channelId: "team", groupLabel: "G1 sales", conversationId: roomId, agentId: "echo", grant: "discuss",
    senders: "all", state: "on", deliveredToday: 0, refusedToday: 0, rules: [], createdAt: "2026-12-01T00:00:00.000Z", files });
  const patches: Record<string, unknown>[] = [];
  await page.route("**/api/plugins", (r: Route) => r.fulfill({ json: { docker: true, plugins: [plugin] } }));
  await page.route(/\/api\/plugins\/bridge\/channels.*$/, (r: Route) => {
    const q = r.request(), path = new URL(q.url()).pathname, m = q.method();
    if (path.endsWith("/channels") && m === "GET") return r.fulfill({ json: { tenants: ["T1"], bindings: [bind()], audit: [], refusesGuests: [] } });
    if (path.endsWith(`/channels/bindings/${B1}`) && m === "PATCH") {
      const body = q.postDataJSON() as { files?: { in?: boolean; out?: boolean; maxBytes?: number; letIn?: string[] } }; patches.push(body);
      const p = body.files ?? {};
      files = { in: p.in ?? files.in, out: p.out ?? files.out, maxBytes: p.maxBytes ?? files.maxBytes, letIn: p.letIn ?? files.letIn };
      return r.fulfill({ json: bind() });
    }
    return r.fulfill({ status: 404, json: { error: "unmocked" } });
  });
  await page.route(/\/api\/conversations\/[^/]+\/channels$/, (r: Route) => r.fulfill({ json: { channels: [] } }));
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const row = page.locator('[data-testid="plugins-row"][data-plugin="bridge"]');
  await row.getByTestId("plugins-settings").focus();
  await page.keyboard.press("Enter");
  const ch = row.getByTestId("plugins-channels");
  await ch.getByTestId("plugins-channel-files-open").focus();
  await page.keyboard.press("Enter");
  const f = ch.getByTestId("plugins-channel-files-form");
  await expect(f).toBeVisible();
  await expect(f.getByTestId("plugins-channel-files-type")).toHaveCount(9);
  await check(page, `${tag} open`, width, "plugins-channel-files-in-switch");

  // A cap over the entry's 20 MB is refused in place and Save moves focus to it.
  await f.getByTestId("plugins-channel-files-cap").fill("21");
  await f.getByTestId("plugins-channel-files-save").focus();
  await page.keyboard.press("Enter");
  await expect(f.getByTestId("plugins-channel-files-cap")).toHaveAttribute("aria-invalid", "true");
  await check(page, `${tag} bad cap`, width, "plugins-channel-files-cap");
  expect(patches).toEqual([]);
  await f.getByTestId("plugins-channel-files-cap").fill("2.5");

  // Let zip in: the not-scanned note shows.
  const zip = f.locator('[data-testid="plugins-channel-files-type"][data-type="application/zip"]');
  await zip.getByTestId("plugins-channel-files-letin").focus();
  await page.keyboard.press("Space");
  await expect(f.getByTestId("plugins-channel-files-types-noscan")).toBeVisible();

  // Files to the group asks first; Escape keeps it off with focus back on the switch.
  await f.getByTestId("plugins-channel-files-out-switch").focus();
  await page.keyboard.press("Space");
  await expect(f.getByTestId("plugins-channel-files-out-warn")).toBeVisible();
  await check(page, `${tag} out ask`, width, "plugins-channel-files-out-yes");
  await page.keyboard.press("Escape");
  await expect(f.getByTestId("plugins-channel-files-out-warn")).toHaveCount(0);
  await expect.poll(() => focusedId(page)).toBe("plugins-channel-files-out-switch");
  await expect(f.getByTestId("plugins-channel-files-out-switch")).not.toBeChecked();
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await expect(f.getByTestId("plugins-channel-files-out-switch")).toBeChecked();
  await check(page, `${tag} out on`, width, "plugins-channel-files-out-switch");

  await f.getByTestId("plugins-channel-files-save").focus();
  await page.keyboard.press("Enter");
  await expect(f).toHaveCount(0);
  expect(patches).toEqual([{ files: { out: true, maxBytes: 2.5 * MB, letIn: ["application/zip"] } }]);
  await expect(page.getByTestId("plugins-note")).toContainText("G1 sales");
});
