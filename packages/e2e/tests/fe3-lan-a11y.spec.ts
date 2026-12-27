// Next 1 [automapal-orcie-fe-3]: Settings → Connections → Home network in a real browser. The HTTPS row's level is a named
// mark, its fix starts with "Fix: ", each address list is named by its intro line, and axe (WCAG 2.2 AA + best practice,
// colour contrast included) finds nothing in en and zh-CN, light and dark, for a warn and a fail row.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

test.use({ bypassCSP: true });
const AXE_JS = process.env.ORCIE_AXE_JS;

async function axe(page: Page, sel: string): Promise<string[]> {
  await page.addScriptTag({ content: readFileSync(AXE_JS!, "utf8") });
  return page.evaluate(async (s) => {
    const w = window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ include: [[s]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  }, sel);
}

const PLAIN = { on: true, port: 7900, addresses: ["http://192.168.1.20:7900", "http://10.0.0.5:7900"], names: ["orcie-box.local"], skipped: [], dropped: 0 };
const TLS = { ...PLAIN, addresses: ["https://192.168.1.20:7900"], names: [], tls: { name: "orcie-box.lan.orcie.automapal.com" } };
const ROWS = {
  warn: { id: "lan-https", code: "lan-https.not_linked", name: "Home network HTTPS", level: "warn", detail: "needs this server linked to the Automapal cloud; the plain http link works meanwhile", fix: "Run `sudo orcie connect` on the server." },
  fail: { id: "lan-https", code: "lan-https.problem", params: { error: ["http_404"] }, name: "Home network HTTPS", level: "fail", detail: "x", fix: "Run `orcie doctor`." },
};

async function open(page: Page, lan: object, row: object) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json() as { features?: Record<string, unknown> };
    await route.fulfill({ response: res, json: { ...body, features: { ...body.features, lan: true } } });
  });
  await page.route("**/api/lan", (r) => r.fulfill({ json: lan }));
  await page.route("**/api/doctor", (r) => r.fulfill({ json: { checks: [row] } }));
  await page.goto("/settings/connections");
  await expect(page.getByTestId("lan-section").getByTestId("lan-https")).toBeVisible();
}

for (const zh of [false, true]) for (const scheme of ["light", "dark"] as const) {
  test(`fe3-lan-a11y-axe ${zh ? "zh-CN" : "en"} ${scheme}`, async ({ page }) => {
    test.skip(!AXE_JS, "set ORCIE_AXE_JS to axe.min.js");
    await signInAsOwner(page.request);
    await page.emulateMedia({ colorScheme: scheme });
    if (zh) await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    for (const lan of [PLAIN, TLS]) for (const level of ["warn", "fail"] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await open(page, lan, ROWS[level]);
      expect(await axe(page, "[data-testid=lan-section]"), `${lan === TLS ? "tls" : "plain"}/${level}`).toEqual([]);
    }
  });
}

test("fe3-lan-a11y-names: the level mark, the Fix: prefix and the named lists", async ({ page }) => {
  await signInAsOwner(page.request);
  await open(page, TLS, ROWS.warn);
  const lan = page.getByTestId("lan-section");
  await expect(lan.getByTestId("lan-https").getByRole("img", { name: "Warning" })).toBeVisible();
  await expect(lan.getByTestId("lan-https-fix")).toHaveText("Fix: Run sudo orcie connect on the server.");
  await expect(lan.getByRole("list", { name: /Use this link on your home network/ })).toContainText("https://orcie-box.lan.orcie.automapal.com:7900");
  await expect(lan.getByRole("list", { name: /The same Orcie by address/ })).toContainText("192.168.1.20:7900");
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await open(page, PLAIN, ROWS.fail);
  await expect(lan.getByTestId("lan-https").getByRole("img", { name: "Failed" })).toBeVisible();
  await expect(lan.getByRole("list", { name: /7900/ })).toContainText("10.0.0.5:7900");
});
