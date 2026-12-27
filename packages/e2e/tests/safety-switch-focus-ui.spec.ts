import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// #858, Settings → Safety (D102, D114): the relaxed-mode and host-agents switches keep keyboard focus while the change is saved,
// and focus goes back to the switch when the turn-on confirm closes (Turn on or Cancel). They used to be disabled while busy,
// which dropped focus to the page. When Turn on fails, focus stays on Turn on, so Enter tries again (#858 part 3). A server of its own: relaxed mode changes what every turn may do. At 1280 and at 390.
// [automapal-orcie-fe-2]
const srv = ownServer("qa-safety-switch-focus-ui");

const SWITCHES = [
  { name: "relaxed mode", sw: "safety-relaxed", confirm: "safety-confirm", note: "safety-note", route: "**/api/safety/relaxed" },
  { name: "host agents", sw: "host-agents-switch", confirm: "host-agents-confirm", note: "host-agents-note", route: "**/api/safety/host-agents" },
] as const;

test.describe("Settings → Safety switches keep focus (#858)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    for (const s of SWITCHES) {
      test(`${s.name}: Space, confirm and Space again keep focus on the switch (${width})`, async ({ page }) => {
        const { cookies } = await srv.owner();
        await page.context().addCookies(cookies);
        await page.setViewportSize({ width, height });
        await page.goto(`${srv.base()}/settings/safety`);
        const sw = page.getByTestId(s.sw);
        await expect(sw).not.toBeChecked();

        // Cancel closes the confirm and gives focus back.
        await sw.focus();
        await page.keyboard.press("Space");
        await expect(page.getByTestId(s.confirm)).toBeVisible();
        await page.getByTestId(`${s.confirm}-no`).focus();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId(s.confirm)).toHaveCount(0);
        await expect(sw).not.toBeChecked();
        await expect(sw).toBeFocused();

        // Turn on from the keyboard: focus is back on the switch once it is saved.
        await page.keyboard.press("Space");
        await page.getByTestId(`${s.confirm}-yes`).focus();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId(s.confirm)).toHaveCount(0);
        await expect(page.getByTestId(s.note)).toBeVisible();
        await expect(sw).toBeChecked();
        await expect(sw).toBeFocused();
        await expect(sw).not.toHaveAttribute("aria-disabled", "true");

        // Off saves at once and the switch keeps focus.
        await page.keyboard.press("Space");
        await expect(sw).not.toBeChecked();
        await expect(page.getByTestId(s.note)).toBeVisible();
        await expect(sw).toBeFocused();
        await expect(sw).not.toHaveAttribute("aria-disabled", "true");
      });

      test(`${s.name}: a failed Turn on keeps focus on Turn on, and Enter tries again (${width})`, async ({ page }) => {
        const { cookies } = await srv.owner();
        await page.context().addCookies(cookies);
        await page.setViewportSize({ width, height });
        // The first PUT fails as a server error would; the second goes through.
        let failed = false;
        await page.route(s.route, async (r) => {
          if (r.request().method() !== "PUT" || failed) return r.fallback();
          failed = true;
          await r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal", code: "internal" }) });
        });
        await page.goto(`${srv.base()}/settings/safety`);
        const sw = page.getByTestId(s.sw);
        await expect(sw).not.toBeChecked();
        await sw.focus();
        await page.keyboard.press("Space");
        const yes = page.getByTestId(`${s.confirm}-yes`);
        await yes.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId(s.note)).toBeVisible();
        expect(failed).toBe(true);
        await expect(page.getByTestId(s.confirm)).toBeVisible();
        await expect(yes).not.toHaveAttribute("aria-disabled", "true");
        await expect(yes).toBeFocused();
        await expect(sw).not.toBeChecked();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId(s.confirm)).toHaveCount(0);
        await expect(sw).toBeChecked();
        await expect(sw).toBeFocused();
        // Leave it off for the next test.
        await page.keyboard.press("Space");
        await expect(sw).not.toBeChecked();
      });
    }
  }
});
