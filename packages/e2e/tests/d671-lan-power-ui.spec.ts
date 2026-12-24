import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #671 (owner report) [automapal-orcie-fe-3]: over the home-network address, "Allow agent to read" failed with no clear
// reason. Now it is off up front with the reason and what to do (open http://localhost:8088 on the computer itself, or run
// `orcie status` there), and a refusal (lan_owner_power) says the same instead of "That didn't work". "Sign in to link"
// works over the LAN since #2779 (a short code); only an older server's lan_owner_power refusal gets the note. The test server only listens on 127.0.0.1, so `via: "lan"` is mocked on top of the real
// session, as in d136-not-encrypted-ui; the notice and the cloud status are mocked in their stated shapes.
const WHY = {
  en: "This can't be done over the home-network address, because it isn't encrypted. Open Orcie on the computer itself or through an SSH tunnel.",
  "zh-CN": "无法通过家庭网络地址执行此操作，因为它没有加密。请在运行 Orcie 的电脑上直接打开，或通过 SSH 隧道打开。",
} as const;
const HINT = {
  en: "On the computer running Orcie, open http://localhost:8088. If that doesn't load, run orcie status (on a server install: sudo orcie status) there: it shows the address.",
  "zh-CN": "在运行 Orcie 的电脑上打开 http://localhost:8088。如果打不开，请在那台电脑上运行 orcie status（服务器安装：sudo orcie status），它会显示地址。",
} as const;
const GENERIC = /That didn't work|没有成功/;
// The why and the hint in one line (settings.lan.ownerPowerHint): a space in en, none in zh-CN.
const JOINED = { en: `${WHY.en} ${HINT.en}`, "zh-CN": `${WHY["zh-CN"]}${HINT["zh-CN"]}` } as const;
const NOTICE = { id: 671, type: "browser.download", agentId: "echo", file: "report.pdf", createdAt: "2026-12-22T10:00:00.000Z" };

async function setUp(page: Page, locale: "en" | "zh-CN", via: "lan" | "local") {
  await signInAsOwner(page.request);
  await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
  if (via === "lan") {
    await page.route("**/api/session", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...body, via: "lan" } });
    });
  }
  await page.route("**/api/notices", (route) => route.request().method() === "GET" ? route.fulfill({ json: { notices: [NOTICE] } }) : route.fallback());
  let cleared = 0;
  await page.route("**/api/agents/*/browser/downloads/clear", (route) => { cleared++; return route.fulfill({ status: 403, json: { code: "lan_owner_power", error: "refused" } }); });
  await page.route("**/api/cloud", (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { offered: true, registered: false, signInReady: false } }) : route.fallback());
  let registered = 0;
  await page.route("**/api/cloud/register", (route) => { registered++; return route.fulfill({ status: 403, json: { code: "lan_owner_power", error: "refused" } }); });
  // An older server: no flow, and its home-network listener refuses the start.
  await page.route("**/api/cloud/lan-link", (route) => route.fulfill({ json: { state: "none" } }));
  await page.route("**/api/cloud/lan-link/start", (route) => { registered++; return route.fulfill({ status: 403, json: { code: "lan_owner_power", error: "refused" } }); });
  return { cleared: () => cleared, registered: () => registered };
}
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// #280: en at 1280 is covered by unit tests in apps/web/test/d671-lan-power.test.tsx: "on the LAN listener it is off before any click…",
// "off the LAN listener, a lan_owner_power refusal shows the reason and hint…", "a lan_owner_power refusal says why and what to do",
// "with the LAN link the button is on…" and "an older server's lan_owner_power refusal says why…"; zh-CN and 390 stay here for layout.
// [automapal-orcie-fe-4]
for (const locale of ["en", "zh-CN"] as const) {
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    if (locale === "en" && w === 1280) continue;
    test(`via lan: Allow is off with the reason and the local address; an older server's link refusal says the same (${locale}, ${w})`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      const calls = await setUp(page, locale, "lan");

      await page.goto("/needs");
      const allow = page.getByTestId("notice-allow");
      await expect(allow).toBeVisible();
      await expect(allow).toBeDisabled();
      await expect(allow).toHaveAttribute("aria-describedby", /(^| )notice-lan-671( |$)/); // #212: the notice text describes it too
      await expect(page.locator("#notice-lan-671")).toBeVisible();
      await expect(page.getByTestId("notice-lan-why")).toHaveText(WHY[locale]);
      await expect(page.getByTestId("notice-lan-hint")).toHaveText(HINT[locale]);
      await expect(page.getByTestId("notices")).not.toContainText(GENERIC);
      expect(calls.cleared()).toBe(0);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`d671-notice-lan-${locale}-${w}.png`), fullPage: true });

      await page.goto("/settings/connections");
      const go = page.getByTestId("cloud-connect");
      await expect(go).toBeVisible();
      await expect(go).toBeEnabled(); // #2779: the short-code link
      await expect(page.getByTestId("cloud-connect-lan-why")).toHaveCount(0);
      await go.click();
      await expect(page.getByTestId("cloud-error-why")).toHaveText(WHY[locale]);
      await expect(page.getByTestId("cloud-error-hint")).toHaveText(HINT[locale]);
      await expect(page.getByTestId("cloud-error")).not.toContainText(GENERIC);
      expect(calls.registered()).toBe(1);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`d671-cloud-lan-${locale}-${w}.png`), fullPage: true });
    });
  }

  // #751 [automapal-orcie-fe]: two more owner powers over the home network, an agent's approval on Needs you and a host
  // (Run on this Mac) hire, give the same note instead of "Something went wrong" / "The hire didn't work". The request and
  // host agents being on are mocked in their stated shapes, so the shared server's state is untouched.
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    test(`via lan: an agent's approval and a host hire say why and what to do (${locale}, ${w})`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await setUp(page, locale, "lan");
      const REFUSED = { status: 403, json: { code: "lan_owner_power", error: "refused" } };
      let answered = 0;
      let hired = 0;
      await page.route(/\/api\/requests(\?.*)?$/, (route) => route.request().method() === "GET"
        ? route.fulfill({ json: { requests: [{ id: 671, agentId: "echo", conversationId: "dm-echo", kind: "approval", state: "open", title: "Delete old logs", action: "rm ~/logs/*.old", createdAt: NOTICE.createdAt }] } })
        : route.fallback());
      await page.route(/\/api\/requests\/\d+\/answer$/, (route) => { answered++; return route.fulfill(REFUSED); });
      await page.route("**/api/safety/host-agents", (route) => route.request().method() === "GET" ? route.fulfill({ json: { on: true } }) : route.fallback());
      await page.route(/\/api\/agents$/, (route) => { if (route.request().method() !== "POST") return route.fallback(); hired++; return route.fulfill(REFUSED); });

      await page.goto("/needs");
      const card = page.getByTestId("request-card");
      await card.getByTestId("request-option").first().click();
      if (await page.getByTestId("request-approve-warning").count()) await card.getByTestId("request-option").first().click();
      const err = page.getByTestId("request-error");
      await expect(err).toHaveText(JOINED[locale]);
      await expect(err).not.toContainText(/Something went wrong|出了点问题/);
      expect(answered).toBe(1);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`d671-approval-lan-${locale}-${w}.png`), fullPage: true });

      await page.goto("/");
      await page.getByTestId("hire-top").click();
      const form = page.getByTestId("hire-form");
      await form.getByTestId("hire-where-host").click();
      await form.getByTestId("hire-name").fill("Walk");
      await form.getByTestId("hire-role").fill("Tester");
      await form.getByTestId("hire-host-folder").fill("~/projects/walk671");
      await form.getByTestId("hire-submit").click();
      const hireErr = form.getByTestId("hire-host-error");
      await expect(hireErr).toHaveText(JOINED[locale]);
      await expect(hireErr).not.toContainText(/The hire didn't work|聘用没有成功/);
      expect(hired).toBe(1);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`d671-hire-lan-${locale}-${w}.png`), fullPage: true });
    });
  }

  // The en case is covered by d671-lan-power.test.tsx "off the LAN listener, a lan_owner_power refusal shows…" and
  // "a lan_owner_power refusal says why and what to do" (#280).
  if (locale !== "en") {
    // When the page doesn't know it came in over the LAN (an older server, a proxy), the refusal itself still says why.
    test(`a lan_owner_power refusal says why and what to do, not the generic error (${locale})`, async ({ page }) => {
      const calls = await setUp(page, locale, "local");
      await page.goto("/needs");
      const allow = page.getByTestId("notice-allow");
      await expect(allow).toBeEnabled();
      await allow.click();
      await expect(page.getByTestId("notice-error-why")).toHaveText(WHY[locale]);
      await expect(page.getByTestId("notice-error-hint")).toHaveText(HINT[locale]);
      await expect(page.getByTestId("notices")).not.toContainText(GENERIC);
      expect(calls.cleared()).toBe(1);
      await page.screenshot({ path: test.info().outputPath(`d671-notice-refused-${locale}.png`), fullPage: true });
    });
  }
}
