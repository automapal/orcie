// #1660 slice 2 [automapal-orcie-fe-3]: Settings → Sign-in → Sessions against the real GET/PUT /api/settings/sessions, at 390
// and 1280 in en and zh-CN. The owner (two-step passed) sees the workspace values and the plain-http LAN cap note, adds a
// per-source override and saves by keyboard; the save is said in a status, survives a reload, a refused value is said on its
// field with focus there; nothing scrolls sideways, and axe (when ORCIE_AXE points at axe.min.js) finds nothing.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}

const srv = ownServer("a11y-1660-session-policy");
test.describe("#1660 Settings → Sign-in → Sessions", () => {
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

let n = 0;
for (const w of [390, 1280]) for (const lang of ["en", "zh-CN"]) {
  test(`sessions policy at ${w}, ${lang}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    // Start each run from the defaults, so the values below are known.
    expect((await request.put("/api/settings/sessions", { headers: { "x-csrf-token": csrf },
      data: { workspace: { idleMs: 14 * 86_400_000, maxMs: 30 * 86_400_000, renew: true, recheckMs: 900_000, graceMs: 3_600_000, geo: "off" }, overrides: [] } })).status()).toBe(200);
    await page.context().addCookies(cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto(`${srv.base()}/settings/signin`);
    const idle = page.getByTestId("session-policy-idle");
    await expect(idle).toHaveValue("14");
    await expect(page.getByTestId("session-policy-max")).toHaveValue("30");
    await expect(page.getByTestId("session-policy-lan-note")).toContainText(lang === "en" ? "20 minutes" : "20 分钟");
    await expect(page.getByTestId("session-policy-overrides-none")).toBeVisible();
    await check(page, `${w} ${lang} loaded`);

    // A value out of range: said on the field, focus moved there, nothing saved.
    // [automapal-orcie-fe-2] selectText, not ControlOrMeta+a (Meta+a on the release Mac, the only place #1720 failed): if the
    // select-all misses, the draft is not "100", Save does nothing and no note shows. The value is checked before Save.
    await idle.selectText();
    await page.keyboard.type("100");
    await expect(idle).toHaveValue("100");
    await page.getByTestId("session-policy-save").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("session-policy-note")).toHaveAttribute("role", "alert");
    await expect(idle).toHaveAttribute("aria-invalid", "true");
    await check(page, `${w} ${lang} refused`, "session-policy-idle");

    // A good value plus an override for password, by keyboard.
    await idle.selectText();
    await page.keyboard.type(String(7 + n));
    await expect(idle).toHaveValue(String(7 + n));
    await page.getByTestId("session-policy-add-source").selectOption("password");
    await page.getByTestId("session-policy-add").focus();
    await page.keyboard.press("Enter");
    const over = page.getByTestId("session-policy-override-password-idle");
    await expect(over).toBeVisible();
    await expect(over, `${w} ${lang} added: focus`).toBeFocused(); // [automapal-orcie-fe-2] Add moves focus there before anything else.
    await over.fill("2");
    await expect(page.getByTestId("session-policy-shorter")).toBeVisible();
    await check(page, `${w} ${lang} edited`);
    await page.getByTestId("session-policy-save").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("session-policy-note")).toHaveAttribute("role", "status");
    await expect(page.getByTestId("session-policy-note")).toHaveText(/./);
    await check(page, `${w} ${lang} saved`, "session-policy-save");

    await page.reload();
    await expect(page.getByTestId("session-policy-idle")).toHaveValue(String(7 + n));
    await expect(page.getByTestId("session-policy-override-password-idle")).toHaveValue("2");
    await expect(page.getByTestId("session-policy-override-password-effective")).toContainText(lang === "en" ? "2 days" : "2 天");
    const got = await (await request.get("/api/settings/sessions")).json();
    expect(got.workspace.idleMs).toBe((7 + n) * 86_400_000);
    expect(got.overrides).toEqual([{ source: "password", idleMs: 2 * 86_400_000 }]);
    n++;
  });
}
});
