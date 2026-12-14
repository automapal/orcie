import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D114 on the page, real routes, a server of its own (the switch is per install): with host agents off, Hire offers no
// "Run on this Mac"; once on, the first owner picks it, a folder outside home is refused in a plain sentence, and a ~/ folder
// hires the agent directly (not through HR), with the host provider and the folder resolved. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// A Claude sign-in of the right shape (the e2e server checks only the shape); a host hire needs Claude signed in.
const FAKE_CLAUDE = `sk-ant-oat01-${"H".repeat(12)}hostHire${"k".repeat(12)}`;

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d114-host-hire-${w}`, { ORCIE_HR: "1" }); // Hire opens beside HR's chat
  test.describe(`host hire at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`Run on this Mac at ${w}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      expect((await request.put("/api/providers/claude", { data: { token: FAKE_CLAUDE }, headers: { [CSRF]: csrf } })).status()).toBe(204);
      fs.mkdirSync(path.join(srv.home(), "projects", "site"), { recursive: true });
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });

      // Off: Hire is HR's form only.
      await page.goto(`${srv.base()}/`);
      await page.getByTestId("hire-top").click();
      await expect(page.getByTestId("hire-form")).toBeVisible();
      await expect(page.getByTestId("hire-submit")).toBeVisible();
      await expect(page.getByTestId("hire-where")).toHaveCount(0);

      expect((await request.put("/api/safety/host-agents", { data: { on: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.goto(`${srv.base()}/`);
      await page.getByTestId("hire-top").click();
      const form = page.getByTestId("hire-form");
      await form.getByTestId("hire-where-host").click();
      await expect(form.getByTestId("hire-host-warn")).toContainText("runs as you");
      await expect(form.getByTestId("hire-size")).toHaveCount(0);
      await form.getByTestId("hire-name").fill("Site");
      await form.getByTestId("hire-role").fill("Web developer");
      await form.getByTestId("hire-host-folder").fill("/etc");
      await form.getByTestId("hire-submit").click();
      await expect(form.getByTestId("hire-host-error")).toContainText("inside your home folder");
      expect(await noOverflow(page)).toBe(0);
      await form.screenshot({ path: test.info().outputPath(`host-hire-${w}.png`) });

      await form.getByTestId("hire-host-folder").fill("~/projects/site");
      await expect(form.getByTestId("hire-host-error")).toHaveCount(0);
      await form.getByTestId("hire-submit").click();
      await expect(page.getByTestId("hire-plan")).toHaveCount(0);
      const agents = ((await (await request.get("/api/agents")).json()) as { agents: { name: string; providerId: string; dmId: string; host?: { folder: string } }[] }).agents;
      const site = agents.find((a) => a.name === "Site");
      expect(site?.providerId).toBe("host");
      expect(site?.host?.folder).toBe(fs.realpathSync(path.join(srv.home(), "projects", "site")));
      await expect(page).toHaveURL(new RegExp(`/c/${site!.dmId}$`));

      // In the chat: where it runs; in the list: the Mac tag. With host agents off: greyed out, and the chat says so.
      await expect(page.getByTestId("host-agent-folder")).toContainText("projects/site");
      await expect(page.getByTestId("host-agent-off")).toHaveCount(0);
      // Slice 2 (kind "host"): no container, so no size in the header and no Resources in its menu.
      await expect(page.getByTestId("agent-resources")).toHaveCount(0);
      await page.getByTestId("agent-menu").click();
      await expect(page.getByTestId("menu-limits")).toBeVisible();
      await expect(page.getByTestId("menu-resources")).toHaveCount(0);
      await page.keyboard.press("Escape");
      // Its Profile has no web access or browser to switch (the server would refuse them).
      await page.getByTestId("edit-profile").click();
      await expect(page.getByTestId("profile-host-tools")).toBeVisible();
      await expect(page.getByTestId("profile-web")).toHaveCount(0);
      expect(await noOverflow(page)).toBe(0);
      await page.getByTestId("form-cancel").click();
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`host-chat-${w}.png`) });
      expect((await request.put("/api/safety/host-agents", { data: { on: false }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.goto(`${srv.base()}/c/${site!.dmId}`);
      await expect(page.getByTestId("host-agent-off")).toContainText("Host agents are off");
      await page.goto(`${srv.base()}/`);
      const row = page.getByTestId("conversation-item").filter({ hasText: "Site" });
      await expect(row.getByTestId("host-tag")).toHaveText("Mac · off");
      await expect(row).toHaveAttribute("data-off", "true");
    });
  });
}
