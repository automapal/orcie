// #183 [automapal-orcie-frontend]: Settings → Export / Import at 390 px in en and zh-CN, keyboard only. After every control
// that hides itself, focus lands on what replaced it (never the page), nothing scrolls sideways, and axe (when ORCIE_AXE
// points at axe.min.js) finds nothing, including the warnings' colour. Export and import routes are mocked as in d131-ui.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? `${e.tagName}:${e.textContent?.trim().slice(0, 20)}`; });
async function check(page: Page, label: string, focus?: string | RegExp) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toMatch(typeof focus === "string" ? new RegExp(`^${focus}$`) : focus);
  else expect(await focusedId(page), `${label}: focus fell to the page`).not.toBe("BODY");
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
const PASS = "correct horse battery staple";
const srv = ownServer("a11y-183");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
for (const lang of ["en", "zh-CN"]) test(`export and import by keyboard at 390 px, ${lang}`, async ({ page }) => {
  test.setTimeout(120_000);
  const { request, csrf, cookies } = await srv.owner();
  await request.post("/api/agents", { data: { name: `Juno${lang}`, providerId: "fake" }, headers: { "x-csrf-token": csrf } });
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  const ready = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 5_300_000, sha256: "3f".repeat(32), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  let polls = 0;
  await page.route("**/api/exports", (r: Route) => r.request().method() === "GET" ? r.fulfill({ json: { exports: [] } }) : r.fulfill({ status: 202, json: { ...ready, state: "running", progress: { done: 1, total: 3 } } }));
  await page.route("**/api/exports/ex1", (r: Route) => r.request().method() === "DELETE" ? r.fulfill({ status: 204 }) : r.fulfill({ json: ++polls < 2 ? { ...ready, state: "running", progress: { done: 2, total: 3 } } : ready }));
  await page.route("**/api/imports", (r: Route) => r.fulfill({ json: { id: "im1" } }));
  await page.route("**/api/imports/im1/preview", (r: Route) => (r.request().postDataJSON() as { passphrase: string }).passphrase !== PASS ? r.fulfill({ status: 400, json: { code: "wrong_passphrase_or_damaged" } }) : r.fulfill({ json: {
    id: "im1", agents: [{ name: "Juno", newName: "Juno 2", conversations: 3, messages: 41, notes: 6, dataBytes: 12_000_000, browser: true, raised: { sudo: true, web: true, browser: true, diskGb: 40, vaultGrants: 2 } }],
    rooms: [{ title: "Launch", agents: 2, linked: true }], vaultEntries: 2, people: 0, schedules: 3, warnings: ["browser_signins", "vault", "names_changed"] } }));
  await page.route("**/api/imports/im1/apply", (r: Route) => r.fulfill({ json: { agents: [], rooms: 1, messages: 46, vaultEntries: 2, schedulesPaused: 3 } }));
  await page.route("**/api/imports/im1", (r: Route) => r.fulfill({ status: 204 }));
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${srv.base()}/settings/export`);
  await expect(page.getByTestId("export-section")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const k = async (id: string, key = "Enter") => { await page.getByTestId(id).first().focus(); await page.keyboard.press(key); };
  await check(page, `${lang} section`, "settings-title");
  await k("export-open"); await check(page, `${lang} export open`, "export-heading");
  await page.getByRole("button", { name: /Cancel|取消/ }).first().focus(); await page.keyboard.press("Enter"); await check(page, `${lang} export cancel`, "export-open");
  await k("export-open");
  await k("export-agent", " "); await k("export-browser", " "); await k("export-vault", " ");
  await page.getByTestId("export-pass").fill(PASS); await page.getByTestId("export-pass-again").fill("x");
  await check(page, `${lang} export mismatch`);
  await page.getByTestId("export-pass-again").fill(PASS);
  await k("export-scope-team", " "); await check(page, `${lang} team`); await k("export-scope-workspace", " "); await check(page, `${lang} workspace`); await k("export-scope-agents", " ");
  await page.getByTestId("export-pass").fill(PASS); await page.getByTestId("export-pass-again").fill(PASS);
  await k("export-start"); await check(page, `${lang} running`, /^export-(heading|download)$/);
  await expect(page.getByTestId("export-ready")).toBeVisible({ timeout: 10_000 }); await check(page, `${lang} ready`, "export-download");
  await k("export-retire"); await check(page, `${lang} retire`);
  await k("export-delete"); await check(page, `${lang} deleted`, "export-heading");
  await k("import-open"); await check(page, `${lang} import open`, "import-heading");
  await page.getByTestId("import-file").focus(); await page.getByTestId("import-file").setInputFiles({ name: "x.orcie", mimeType: "application/octet-stream", buffer: Buffer.from("x") });
  await expect(page.getByTestId("import-pass")).toBeVisible(); await check(page, `${lang} import pass`, "import-pass");
  await page.getByTestId("import-pass").fill("wrong"); await k("import-open-preview"); await expect(page.getByTestId("import-error")).toBeVisible(); await check(page, `${lang} wrong pass`, "import-pass");
  await page.getByTestId("import-pass").fill(PASS); await k("import-open-preview"); await expect(page.getByTestId("import-preview")).toBeVisible(); await check(page, `${lang} preview`, "import-preview-lead");
  await k("import-apply"); await expect(page.getByTestId("import-done")).toBeVisible(); await check(page, `${lang} done`, "import-done-lead");
  await page.getByTestId("import-done").locator("xpath=..").getByRole("button").last().focus(); await page.keyboard.press("Enter"); await check(page, `${lang} close`, "import-open");
  await k("import-open"); await page.getByTestId("import-file").focus(); await page.getByTestId("import-file").setInputFiles({ name: "x.orcie", mimeType: "application/octet-stream", buffer: Buffer.from("x") });
  await expect(page.getByTestId("import-pass")).toBeVisible(); await k("import-cancel"); await check(page, `${lang} import cancel`, "import-open");
});
