import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ownServer, totp, type OwnServer } from "./own-server";

// #174 a11y, Get started + Pairing + Two-factor, by keyboard at 390 in en and zh-CN. Before the fixes, focus fell to <body> after
// Get started's "Message <agent>" (the DM opened with nothing focused), on the Two-factor page when it opened, after Start and
// after the first code (the recovery codes), after Done, and when a pasted pairing code was accepted (on both Orcies, the
// fingerprint check). axe-core 4.14 also flagged the status dot's aria-label on a <span> with no role (fixed on main by #953).
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice), as in p287-peers-share-a11y.spec.ts. [automapal-orcie-frontend]
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const PHONE = { width: 390, height: 844 };
const LANGS = ["en", "zh-CN"] as const;
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "body" : e.dataset.testid ?? e.tagName.toLowerCase(); });
const press = async (page: Page, testid: string, key = "Enter") => { await page.getByTestId(testid).first().focus(); await page.keyboard.press(key); };
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

for (const lang of LANGS) {
  test.describe(`#174 Get started + Two-factor by keyboard (${lang} 390)`, () => {
    test.describe.configure({ mode: "serial", timeout: 120_000 });
    const srv = ownServer(`a11y-174-gs-2fa-${lang}`);
    const token = () => readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    /** A fresh owner session that has not set up two-factor (as twofa-ui.spec.ts does). */
    async function ownerPage(browser: Browser): Promise<Page> {
      const ctx = await browser.newContext({ viewport: PHONE });
      await ctx.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      expect((await ctx.request.post(`${srv.base()}/api/test/login`, { data: { as: "owner" }, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
      const page = await ctx.newPage();
      await page.goto(`${srv.base()}/`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      return page;
    }
    async function openGetStarted(page: Page) {
      await page.goto(`${srv.base()}/`);
      await press(page, "gs-phone");
      await expect(page.getByTestId("gs-title")).toBeFocused();
    }

    test("Get started: the agent steps focus the message box, the two-factor step the page title", async ({ browser }) => {
      const page = await ownerPage(browser);
      await openGetStarted(page);
      await axeClean(page, "get started");
      for (const step of ["gs-hello", "gs-answer"]) {
        await openGetStarted(page);
        await press(page, step);
        await expect(page).toHaveURL(/\/c\//);
        await expect(page.getByTestId("composer-input")).toBeFocused();
        await axeClean(page, `after ${step}`);
      }
      await openGetStarted(page);
      await press(page, "gs-twofa");
      await expect(page).toHaveURL(/\/settings\/two-factor$/);
      await expect(page.getByTestId("twofa-title")).toBeFocused();
      await page.context().close();
    });

    test("Two-factor: focus follows open, Start, the first code and Done", async ({ browser }) => {
      const page = await ownerPage(browser);
      await press(page, "twofa-setup");
      await expect(page.getByTestId("twofa-title")).toBeFocused();
      await axeClean(page, "two-factor open");
      await press(page, "twofa-start");
      await expect(page.getByTestId("qr-code")).toBeVisible();
      await expect(page.getByTestId("twofa-scan-lead")).toBeFocused();
      await axeClean(page, "two-factor scan");
      await press(page, "twofa-code");
      await page.keyboard.type("000000");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.getByTestId("twofa-code")).toBeFocused();
      await page.locator("details.secret summary").focus();
      await page.keyboard.press("Enter");
      const secret = ((await page.getByTestId("twofa-secret").textContent()) ?? "").replace(/\s/g, "");
      await page.getByTestId("twofa-code").fill(totp(secret, Date.now()));
      await page.getByTestId("twofa-code").press("Enter");
      await expect(page.getByTestId("recovery-codes")).toBeVisible();
      await expect(page.getByTestId("twofa-codes-lead")).toBeFocused();
      await axeClean(page, "recovery codes");
      await noOverflow(page);
      await press(page, "recovery-saved", "Space");
      await expect(page.getByTestId("twofa-done")).toBeEnabled();
      await press(page, "twofa-done");
      await expect(page.getByTestId("twofa-setup")).toHaveCount(0);
      await expect.poll(() => focusedId(page)).toMatch(/^gs-(phone|title)$/);
      await axeClean(page, "home after two-factor");
      await page.context().close();
    });
  });

  test.describe(`#174 Pairing by keyboard (${lang} 390)`, () => {
    test.describe.configure({ mode: "serial", timeout: 120_000 });
    const peer = (n: string) => ({ ORCIE_INSTANCE_NAME: n, ORCIE_PEER_HOST: "127.0.0.1", ORCIE_EXTERNAL_HOST: "off", ORCIE_TEST_PAIRING_POLL_MS: "200" });
    const a = ownServer(`a11y-174-pair-a-${lang}`, peer("Alpha"));
    const b = ownServer(`a11y-174-pair-b-${lang}`, peer("Beta"));
    test.beforeAll(async () => { await a.setup(); await b.setup(); });
    test.afterAll(async () => { await a.teardown(); await b.teardown(); });

    test("an accepted code moves focus to the fingerprint check on both Orcies", async ({ browser }) => {
      const open = async (s: OwnServer) => {
        const { cookies } = await s.owner();
        const ctx = await browser.newContext({ viewport: PHONE });
        await ctx.addCookies(cookies);
        await ctx.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
        const p = await ctx.newPage();
        await p.goto(`${s.base()}/settings/connections`);
        await expect(p.getByTestId("pair-section")).toBeVisible();
        return p;
      };
      const pa = await open(a); const pb = await open(b);
      await axeClean(pa, "pairing");
      await press(pa, "pair-create");
      await expect(pa.getByTestId("pair-code")).toBeVisible();
      await axeClean(pa, "pairing code");
      const code = ((await pa.getByTestId("pair-code").textContent()) ?? "").trim();
      await press(pb, "pair-enter");
      await expect(pb.getByTestId("pair-paste")).toBeFocused();
      await pb.keyboard.insertText(code);
      await press(pb, "pair-accept");
      await expect(pb.getByTestId("pair-fingerprint")).toBeFocused();
      await axeClean(pb, "fingerprint (pasted)");
      await noOverflow(pb);
      await expect(pa.getByTestId("pair-fingerprint")).toBeFocused({ timeout: 15_000 });
      await axeClean(pa, "fingerprint (made the code)");
      await pa.context().close(); await pb.context().close();
    });
  });
}
