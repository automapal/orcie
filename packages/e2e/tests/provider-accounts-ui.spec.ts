import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, serviceToken, signInAsOwner } from "./helpers";
import { ownServer } from "./own-server";

// #474: the per-agent provider account picker: Resources at desktop and phone widths (en + zh-CN), and the Hire picker
// only on the Mac/host path. The e2e server has no accounts yet (that slice is separate), so its /accounts routes and the
// seeded agent's providerAccountId are answered here. Author: automapal-orcie-fe-4 [automapal-orcie-fe-4].
const account = (id: string, providerId: string, label: string, signedIn = true) =>
  ({ id, providerId, label, signedIn, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });
const accountsFor = async (providerId: string) => providerId === "openai"
  ? [account("acct_open", "openai", "OpenAI work"), account("acct_open_personal", "openai", "OpenAI personal"), account("acct_open_old", "openai", "OpenAI old", false)]
  : [account("acct_old", "claude", "Old", false), account("acct_default", "claude", "Default"), account("acct_work", "claude", "Work")];

async function stubModels(page: Page) {
  await page.route("**/api/models", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { providers?: unknown[] };
    const providers = [
      { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
      { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
    ];
    await route.fulfill({ response: res, json: { ...body, providers: [...(body.providers ?? []).filter((p) => (p as { id?: string }).id !== "claude" && (p as { id?: string }).id !== "openai"), ...providers] } });
  });
  await page.route("**/api/providers/*/accounts", async (route) => {
    const providerId = new URL(route.request().url()).pathname.split("/")[3] ?? "";
    await route.fulfill({ json: { accounts: await accountsFor(providerId) } });
  });
}

const LOCALES = ["en", "zh-CN"] as const;
const WIDTHS = [[1280, 800], [390, 844]] as const;
const zh = (loc: string) => loc === "zh-CN";

for (const loc of LOCALES) for (const [width, height] of WIDTHS) {
  test(`Resources account picker switches account on its own (${loc} ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    const name = `Acct ${loc} ${width} ${Date.now().toString(36)}`;
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const agent = await seeded.json() as { id: string; dmId: string };
    await page.route("**/api/agents", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json() as { agents: { id: string; providerAccountId?: string }[] };
      for (const a of body.agents) if (a.id === agent.id) a.providerAccountId = "acct_default";
      await route.fulfill({ response: res, json: body });
    });
    await stubModels(page);
    const sent: unknown[] = [];
    await page.route(`**/api/agents/${agent.id}/resources`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { agent: { id: agent.id, name, providerId: "claude", model: "sonnet", providerAccountId: "acct_work" } } });
    });
    await page.goto(`/c/${agent.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    const pick = dlg.getByTestId("resources-account-pick");
    await expect(pick).toHaveValue("acct_default");
    const now = zh(loc) ? "（当前）" : " (now)";
    await expect(pick.locator("option")).toHaveText([`Default${now}`, "Work"]);
    await pick.selectOption("acct_work");
    await expect(dlg.getByTestId("resources-account-move")).toContainText(zh(loc)
      ? `保存后，${name} 会在当前回复结束后改用该账号重启。记忆和工作会保留。`
      : `Saving restarts ${name} on that account`);
    await expect(dlg.getByTestId("resources-save")).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`resources-account-${loc}-${width}.png`) });
    // #94: the other locales and widths check text and layout only; saving runs once, in en at 1280. [automapal-orcie-frontend]
    if (zh(loc) || width !== 1280) return;
    await dlg.getByTestId("resources-save").click();
    await expect(dlg).toHaveCount(0);
    expect(sent).toEqual([{ providerAccountId: "acct_work" }]);
    await expect(page.getByTestId("agent-menu-note")).toContainText(zh(loc) ? `${name} 会在当前回复结束后切换账号并重启。` : `${name} will switch accounts`);
  });
}

for (const loc of LOCALES) for (const [width, height] of WIDTHS) {
  test(`Container hire has no account picker and no Provider account line (${loc} ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    const hr = ((await (await page.request.get("/api/agents")).json()).agents as { id: string; role: string }[]).find((a) => a.role === "hr")!;
    await stubModels(page);
    const accountRequests: string[] = [];
    page.on("request", (r) => { if (/\/api\/providers\/(?!local\/)[^/]+\/accounts/.test(r.url())) accountRequests.push(r.url()); });
    await page.goto(`/c/${hr.id}`);
    await page.getByTestId("hire-top").click();
    const form = page.getByTestId("hire-form");
    await expect(form.getByTestId("hire-model")).toBeVisible();
    await expect(form.getByTestId("hire-account")).toHaveCount(0);
    // #94: the other locales and widths check the form only; sending the hire runs once, in en at 1280. [automapal-orcie-frontend]
    if (zh(loc) || width !== 1280) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); return; }
    const name = `ContainerHire ${loc} ${width} ${Date.now().toString(36)}`;
    await form.getByTestId("hire-name").fill(name);
    await form.getByTestId("hire-role").fill("Writer");
    await expect(form.getByTestId("hire-submit")).toBeEnabled();
    await form.getByTestId("hire-submit").click();
    await expect(page.getByTestId("hire-plan")).toHaveCount(0);
    const post = page.locator(".post", { hasText: `Please hire an agent named ${name}.` }).first();
    await expect(post).toContainText("AI provider: Claude (claude) Model: sonnet");
    await expect(post).not.toContainText("Provider account:");
    expect(accountRequests).toEqual([]);
  });
}

// The Hire account picker is only for a Mac hire; its own server has host agents switched on and Claude signed in.
const FAKE_CLAUDE = `sk-ant-oat01-${"H".repeat(12)}hostHire${"k".repeat(12)}`;
for (const [width, height] of WIDTHS) {
  const srv = ownServer(`qa-provider-accounts-host-${width}`, { ORCIE_HR: "1" });
  test.describe(`host hire account picker at ${width}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });
    for (const loc of LOCALES) {
      test(`shows Claude's two signed-in accounts (${loc} ${width})`, async ({ page }) => {
        const { request, csrf, cookies } = await srv.owner();
        expect((await request.put("/api/providers/claude", { data: { token: FAKE_CLAUDE }, headers: { [CSRF]: csrf } })).status()).toBe(204);
        expect((await request.put("/api/safety/host-agents", { data: { on: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
        fs.mkdirSync(path.join(srv.home(), "projects", "site"), { recursive: true });
        await page.context().addCookies(cookies);
        await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
        await page.setViewportSize({ width, height });
        await page.route("**/api/providers/*/accounts", async (route) => {
          const providerId = new URL(route.request().url()).pathname.split("/")[3] ?? "";
          await route.fulfill({ json: { accounts: await accountsFor(providerId) } });
        });
        await page.goto(`${srv.base()}/`);
        await page.getByTestId("hire-top").click();
        const form = page.getByTestId("hire-form");
        await form.getByTestId("hire-where-host").click();
        const pick = form.getByTestId("hire-account");
        await expect(pick).toBeVisible();
        await expect(pick).toHaveValue("acct_default");
        await expect(pick.locator("option")).toHaveText(["Default", "Work"]);
        await pick.selectOption("acct_work");
        await expect(pick).toHaveValue("acct_work");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.screenshot({ path: test.info().outputPath(`hire-account-host-${loc}-${width}.png`) });
      });
    }
  });
}
