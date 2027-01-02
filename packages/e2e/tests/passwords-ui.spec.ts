import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D57 on the page, end to end: the owner's Passwords page (D122: its own sidebar item, a panel per login). Add an entry with the masked field, give it to an
// agent, change it, and remove it (asking first), at 1280 and at 390. QA's secret rules (D59): the password is never readable
// on screen, never in the page's HTML, browser storage, the address or the console, and no owner route ever returns it.
// A server of its own: vault writes need an owner who passed 2FA (D56).
const srv = ownServer("qa-passwords-ui");
const CANARY = "pwUiCanary42";

async function leaks(page: Page, consoleLines: readonly string[]) {
  return page.evaluate((c) => ({
    text: document.body.innerText.includes(c),
    html: document.documentElement.outerHTML.includes(c),
    storage: JSON.stringify({ ...localStorage }).includes(c) || JSON.stringify({ ...sessionStorage }).includes(c),
    url: location.href.includes(c),
  }), CANARY).then((r) => ({ ...r, console: consoleLines.some((l) => l.includes(CANARY)) }));
}
const none = { text: false, html: false, storage: false, url: false, console: false };
const uniq = () => Math.random().toString(36).slice(2, 8);

test.describe("Passwords page (D57)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`add, give to an agent, change and remove a password (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const agentName = `Pw${uniq()}`;
      const made = await request.post("/api/agents", { data: { name: agentName, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(made.ok()).toBe(true);
      await page.context().addCookies(cookies);
      const lines: string[] = [];
      page.on("console", (m) => lines.push(m.text()));
      await page.setViewportSize({ width, height });
      const service = `site${uniq()}`;

      // D122: from the sidebar, in the app.
      await page.goto(`${srv.base()}/`);
      await expect(page.getByTestId("conversation-list")).toBeVisible();
      await page.getByTestId("open-passwords").click();
      await expect(page).toHaveURL(/\/settings\/passwords$/);
      await expect(page.getByTestId("passwords-page")).toBeVisible();
      // VAULT_ENABLED is on: the page no longer says agents can't use passwords.
      await expect(page.getByTestId("vault-off")).toHaveCount(0);

      await page.getByTestId("vault-add").click();
      await page.getByTestId("vault-service").fill(service);
      await page.getByTestId("vault-new-account").fill("me@example.com");
      await page.getByTestId("vault-new-url").fill("https://login.example/signin");
      const secret = page.getByTestId("vault-new-secret");
      expect(await secret.evaluate((e: HTMLInputElement) => ({ type: e.type, auto: e.getAttribute("autocomplete"), mask: getComputedStyle(e).getPropertyValue("-webkit-text-security"), form: e.form !== null })))
        .toEqual({ type: "text", auto: "off", mask: "disc", form: false });
      await secret.focus();
      await page.keyboard.insertText(CANARY);
      expect(await leaks(page, lines)).toEqual(none);
      await page.screenshot({ path: test.info().outputPath(`passwords-add-${width}.png`), fullPage: true });
      await page.getByTestId("vault-new-save").click();
      await expect(page.getByTestId("vault-note")).toContainText(`Saved the password for ${service}.`);
      const row = page.getByTestId(`vault-entry-${service}`);
      await expect(row).toContainText("me@example.com");
      await expect(row).toContainText("login.example");
      await expect(page.getByTestId(`vault-who-${service}`)).toHaveText("No agent can use it.");
      expect(await leaks(page, lines)).toEqual(none);

      // Give it to the agent with its switch in the row's panel, which saves at once; connected agents aren't offered.
      await page.getByTestId(`vault-open-${service}`).click();
      await expect(page.getByTestId(`vault-open-${service}`)).toHaveAttribute("aria-expanded", "true");
      await page.getByTestId(`vault-grant-${service}-${agentName}`).check();
      await expect(page.getByTestId(`vault-who-${service}`)).toHaveText(`Used by ${agentName}.`);
      await expect(page.getByTestId(`vault-grant-${service}-${agentName}`)).toBeChecked();

      // A shared password can't be shortened below 8 characters; a longer new one goes through.
      await page.getByTestId(`vault-edit-${service}`).click();
      await page.getByTestId(`vault-${service}-secret`).focus();
      await page.keyboard.insertText("short");
      await page.getByTestId(`vault-${service}-save`).click();
      await expect(page.getByTestId(`vault-${service}-problem`)).toContainText("8 characters or more");
      await expect(page.getByTestId(`vault-${service}-secret`)).toHaveValue("");
      await page.getByTestId(`vault-${service}-account`).fill("other@example.com");
      await page.getByTestId(`vault-${service}-secret`).focus();
      await page.keyboard.insertText(`${CANARY}-2`);
      await page.getByTestId(`vault-${service}-save`).click();
      await expect(page.getByTestId("vault-note")).toContainText(`Saved the changes to ${service}.`);
      await expect(row).toContainText("other@example.com");
      expect(await leaks(page, lines)).toEqual(none);
      await page.screenshot({ path: test.info().outputPath(`passwords-list-${width}.png`), fullPage: true });

      // The server keeps the grant and never hands back the secret.
      const listed = await (await request.get("/api/vault")).json();
      expect(JSON.stringify(listed)).not.toContain(CANARY);
      expect(listed.entries.find((e: { service: string }) => e.service === service).grantedTo).toEqual([(await made.json()).id]);

      // Nothing overflows sideways on a phone.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      // A reload lands back on the page; Remove asks first, Cancel keeps it, the confirm removes it.
      await page.reload();
      await expect(row).toBeVisible();
      await page.getByTestId(`vault-open-${service}`).click();
      await page.getByTestId(`vault-remove-${service}`).click();
      await expect(page.getByTestId(`vault-remove-ask-${service}`)).toContainText("The agents using it lose it too.");
      await page.getByTestId(`vault-remove-cancel-${service}`).click();
      await expect(row).toBeVisible();
      await page.getByTestId(`vault-remove-${service}`).click();
      await page.getByTestId(`vault-remove-confirm-${service}`).click();
      await expect(row).toHaveCount(0);
      await expect(page.getByTestId("vault-note")).toContainText(`Deleted the password for ${service}.`);
      expect(await leaks(page, lines)).toEqual(none);
    });
  }

  // #455: every agent is admin (sudo) and keeps its passwords: the grant goes through, no confirm, the row says "admin (sudo)".
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`a password can be given to an agent with sudo, with no confirm (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const agentName = `Su${uniq()}`;
      const made = await request.post("/api/agents", { data: { name: agentName, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(made.ok()).toBe(true);
      const id = ((await made.json()) as { id?: string; agent?: { id: string } }).id ?? "";
      const on = await request.put(`/api/agents/${id}/sudo`, { data: { on: true }, headers: { [CSRF]: csrf } });
      expect(on.ok()).toBe(true);
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width, height });
      const service = `sudo${uniq()}`;
      await page.goto(`${srv.base()}/settings/passwords`);
      await page.getByTestId("vault-add").click();
      await page.getByTestId("vault-service").fill(service);
      await page.getByTestId("vault-new-account").fill("me@example.com");
      await page.getByTestId("vault-new-url").fill("https://login.example/signin");
      await page.getByTestId("vault-new-secret").focus();
      await page.keyboard.insertText(CANARY);
      await page.getByTestId("vault-new-save").click();
      await expect(page.getByTestId("vault-note")).toContainText(`Saved the password for ${service}.`);
      await page.getByTestId(`vault-open-${service}`).click();
      await expect(page.getByTestId(`vault-sudo-${service}-${agentName}`)).toHaveText("admin (sudo)");
      await page.getByTestId(`vault-grant-${service}-${agentName}`).check();
      await expect(page.getByTestId(`vault-who-${service}`)).toHaveText(`Used by ${agentName}.`);
      await expect(page.getByTestId(`vault-grant-${service}-${agentName}`)).toBeChecked();
      await expect(page.getByTestId("sudo-confirm")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`an entry with no sign-in site offers to set it, suggesting Google's for Gmail (${width})`, async ({ page }) => {
      const { cookies } = await srv.owner();
      const service = `gmail${uniq()}`;
      // D69: a new entry needs a site, so this is one saved before that rule (test-only route).
      expect((await srv.control("POST", "/api/test/vault/legacy-entry", { service, account: "me@gmail.com", secret: "long-enough-1" })).status).toBe(201);
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/passwords`);
      await page.getByTestId(`vault-open-${service}`).click();
      await expect(page.getByTestId(`vault-no-site-${service}`)).toContainText("No sign-in site");
      await page.getByTestId(`vault-set-site-${service}`).click();
      await expect(page.getByTestId(`vault-${service}-url`)).toBeFocused();
      await page.getByTestId(`vault-${service}-url-use`).click();
      await expect(page.getByTestId(`vault-${service}-url`)).toHaveValue("https://accounts.google.com");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`vault-set-site-${width}.png`) });
      await page.getByTestId(`vault-${service}-save`).click();
      await expect(page.getByTestId(`vault-entry-${service}`)).toContainText("accounts.google.com");
      await expect(page.getByTestId(`vault-no-site-${service}`)).toHaveCount(0);
    });
  }

  test("a duplicate name gets plain words, and the form stays open", async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const service = `dup${uniq()}`;
    expect((await request.post("/api/vault", { data: { service, account: "a", secret: "long-enough-1", url: "https://login.example/signin" }, headers: { [CSRF]: csrf } })).status()).toBe(201);
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${srv.base()}/settings/passwords`);
    await page.getByTestId("vault-add").click();
    await page.getByTestId("vault-service").fill(service.toUpperCase());
    await page.getByTestId("vault-new-account").fill("b");
    await page.getByTestId("vault-new-url").fill("https://login.example/signin");
    await page.getByTestId("vault-new-secret").focus();
    await page.keyboard.insertText(CANARY);
    await page.getByTestId("vault-new-save").click();
    await expect(page.getByTestId("vault-note")).toContainText("You already keep a password called");
    await expect(page.getByTestId("vault-form-new")).toBeVisible();
    await expect(page.getByTestId("vault-new-secret")).toHaveValue("");
  });
});
