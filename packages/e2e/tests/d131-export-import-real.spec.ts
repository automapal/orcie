import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CSRF } from "./helpers";
import { ownServer, type OwnServer } from "./own-server";

// D131 on the real routes: export one agent from one Orcie, import it into a second Orcie of its own, through the page.
// Server A: an agent with a message in its DM; Settings → Export and import, tick it, the passphrase twice, Export, Download.
// Server B: an agent of the same name already there, so the import renames it. A wrong passphrase and a tampered file are refused
// in words; Cancel deletes an upload; the right file and passphrase give the preview (the new name), apply, done, and the
// agent's DM there holds the message. Each server in its own browser context (cookies are per host, not per port).
// At 1280 and 390. Author: automapal-frontend-dev.
const A = ownServer("fe-d131-real-a");
const B = ownServer("fe-d131-real-b");
const PASS = "correct horse battery staple";
let dir = "";
test.beforeAll(async () => { await A.setup(); await B.setup(); dir = mkdtempSync(join(tmpdir(), "d131-")); });
test.afterAll(async () => { await A.teardown(); await B.teardown(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function pageFor(browser: Browser, srv: OwnServer, w: number, h: number) {
  const { request, csrf, cookies } = await srv.owner();
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, acceptDownloads: true });
  await ctx.addCookies(cookies);
  return { request, csrf, ctx, page: await ctx.newPage() };
}
async function upload(page: Page, file: string) {
  await page.getByTestId("import-open").click();
  await page.getByTestId("import-file").setInputFiles(file);
  await expect(page.getByTestId("import-pass")).toBeVisible({ timeout: 20_000 });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`export an agent from one Orcie and import it into another at ${w}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const name = `Nova${w}`;
    const note = `remember the launch plan ${w}`;

    // Server A: the agent, and a message in its DM.
    const a = await pageFor(browser, A, w, h);
    const made = await a.request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: a.csrf } });
    expect(made.status()).toBe(201);
    const nova = (await made.json()) as { id: string; dmId: string };
    expect((await a.request.post(`/api/conversations/${nova.dmId}/messages`, { data: { text: note, clientMessageId: `d131-${w}` }, headers: { [CSRF]: a.csrf } })).ok()).toBe(true);

    await a.page.goto(`${A.base()}/settings/export`);
    await expect(a.page.getByTestId("export-section")).toBeVisible(); // features.exports is on with the routes
    await a.page.getByTestId("export-open").click();
    await a.page.locator(`[data-testid="export-agent"][data-agent="${nova.id}"]`).check();
    await a.page.getByTestId("export-pass").fill(PASS);
    await a.page.getByTestId("export-pass-again").fill(PASS);
    await a.page.getByTestId("export-start").click();
    await expect(a.page.getByTestId("export-ready")).toBeVisible({ timeout: 60_000 });
    expect(await noOverflow(a.page)).toBeLessThanOrEqual(0);
    await a.page.getByTestId("export-card").screenshot({ path: test.info().outputPath(`d131-real-ready-${w}.png`) });
    const sha = (await a.page.getByTestId("export-sha").textContent())?.trim();
    const dl = a.page.waitForEvent("download");
    await a.page.getByTestId("export-download").click();
    const file = join(dir, `nova-${w}.orcie`);
    await (await dl).saveAs(file);
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 13).toString()).toBe("orcie-bundle\n");
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
    // Delete now: the file is gone from the server, and the card is back at the start (a reload doesn't bring it back).
    await a.page.getByTestId("export-delete").click();
    await expect(a.page.getByTestId("export-scope")).toBeVisible();
    expect(((await (await a.request.get("/api/exports")).json()) as { exports: { state: string }[] }).exports.filter((e) => e.state === "ready")).toEqual([]);
    // The passphrase is in no storage or address on A.
    expect(await a.page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href)).not.toContain(PASS);
    await a.ctx.close();

    // Server B: an agent with the same name is already there.
    const b = await pageFor(browser, B, w, h);
    expect((await b.request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: b.csrf } })).status()).toBe(201);
    await b.page.goto(`${B.base()}/settings/export`);
    await expect(b.page.getByTestId("export-section")).toBeVisible();

    // A tampered file: one byte changed past the header.
    const bad = join(dir, `tampered-${w}.orcie`);
    const t = Buffer.from(bytes); const at = t.length - 40; t[at] = (t[at] ?? 0) ^ 0xff; writeFileSync(bad, t);
    await upload(b.page, bad);
    await b.page.getByTestId("import-pass").fill(PASS);
    await b.page.getByTestId("import-open-preview").click();
    await expect(b.page.getByTestId("import-error")).toBeVisible({ timeout: 30_000 });
    await expect(b.page.getByTestId("import-error")).not.toHaveText("That didn't work. Try again.");
    await b.page.getByTestId("import-cancel").click();

    // The real file: a wrong passphrase, then Cancel, then the right one.
    await upload(b.page, file);
    await b.page.getByTestId("import-pass").fill("not the passphrase at all");
    await b.page.getByTestId("import-open-preview").click();
    await expect(b.page.getByTestId("import-error")).toHaveText("That passphrase doesn't open this file, or the file is damaged.", { timeout: 30_000 });
    await b.page.getByTestId("import-cancel").click();
    await expect(b.page.getByTestId("import-open")).toBeVisible();

    await upload(b.page, file);
    await b.page.getByTestId("import-pass").fill(PASS);
    await b.page.getByTestId("import-open-preview").click();
    const row = b.page.getByTestId("import-agent");
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText(`${name} will be called`);
    await expect(b.page.locator('[data-testid="import-warning"][data-kind="names_changed"]')).toBeVisible();
    expect(await noOverflow(b.page)).toBeLessThanOrEqual(0);
    await b.page.getByTestId("import-card").screenshot({ path: test.info().outputPath(`d131-real-preview-${w}.png`) });
    await b.page.screenshot({ path: test.info().outputPath(`d131-real-preview-page-${w}.png`), fullPage: true }); // the commander: the section in its page too
    await b.page.getByTestId("import-apply").click();
    const done = b.page.getByTestId("import-done");
    await expect(done).toContainText("paused", { timeout: 60_000 });
    await b.page.getByTestId("import-card").screenshot({ path: test.info().outputPath(`d131-real-done-${w}.png`) });
    await done.locator("a").first().click();
    // The owner's message came across (the fake agent's reply quotes it, so take the first).
    await expect(b.page.getByTestId("message").filter({ hasText: note }).first()).toBeVisible({ timeout: 15_000 });
    expect(await b.page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href)).not.toContain(PASS);
    await b.ctx.close();
  });
}
