import { expect, test } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #858, Settings → Agents (D71): the sudo switch keeps keyboard focus while the change is saved, so Space can turn it back
// at once. It used to be disabled while busy, which dropped focus to the page. At 1280 and at 390. [automapal-orcie-fe-2]
const srv = ownServer("qa-agents-sudo-ui");
const uniq = () => Math.random().toString(36).slice(2, 8);

test.describe("Settings → Agents sudo switch (#858)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`Space toggles sudo and the switch keeps focus (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const name = `Su${uniq()}`;
      const made = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(made.ok(), await made.text()).toBe(true);
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/agents`);
      const sw = page.getByTestId(`sudo-${name}`);
      // D152: a new container agent starts with sudo on.
      await expect(sw).toBeChecked();
      await sw.focus();
      await page.keyboard.press("Space");
      await expect(page.getByTestId("sudo-note")).toContainText(`${name} no longer has sudo`);
      await expect(sw).not.toBeChecked();
      await expect(sw).toBeFocused();
      await expect(sw).not.toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Space");
      await expect(page.getByTestId("sudo-note")).toContainText(`${name} has sudo in its own container now`);
      await expect(sw).toBeChecked();
      await expect(sw).toBeFocused();
      await expect(page.getByTestId(`sudo-state-${name}`)).toHaveText("Sudo on");
    });
  }
});
