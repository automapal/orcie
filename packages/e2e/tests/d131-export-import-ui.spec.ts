import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D131 slice 7 on the page: Settings → Export and import, at 1280 and 390. A real owner session with two-step and real
// agents; the export and import routes are mocked (slices 2, 3 and 6 aren't served yet) with the contract's shapes. Export one
// agent with both warnings, see it ready with Download as a plain link; import a file: a wrong passphrase in words, then the
// preview (renamed agent, raised settings, warnings), apply, done. Cancel deletes the upload. The passphrase never reaches
// storage or the URL. Shots for the commander. Author: automapal-frontend-dev.
const srv = ownServer("fe-d131-xi");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const PASS = "correct horse battery staple";
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function mockRoutes(page: Page, seen: { exports: unknown[]; previews: unknown[]; uploads: number; deletes: string[] }) {
  const ready = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 5_300_000, sha256: "3f".repeat(32), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  let polls = 0;
  await page.route("**/api/exports", async (r: Route) => {
    if (r.request().method() === "GET") return r.fulfill({ contentType: "application/json", body: JSON.stringify({ exports: [] }) });
    seen.exports.push(r.request().postDataJSON());
    await r.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ ...ready, state: "running", progress: { done: 1, total: 3 } }) });
  });
  await page.route("**/api/exports/ex1", async (r: Route) => {
    if (r.request().method() === "DELETE") { seen.deletes.push("ex1"); return r.fulfill({ status: 204 }); }
    polls++;
    await r.fulfill({ contentType: "application/json", body: JSON.stringify(polls < 2 ? { ...ready, state: "running", progress: { done: 2, total: 3 } } : ready) });
  });
  await page.route("**/api/imports", async (r: Route) => { seen.uploads++; await r.fulfill({ contentType: "application/json", body: JSON.stringify({ id: "im1" }) }); });
  await page.route("**/api/imports/im1/preview", async (r: Route) => {
    const body = r.request().postDataJSON() as { passphrase: string };
    seen.previews.push(body);
    if (body.passphrase !== PASS) return r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "wrong_passphrase_or_damaged" }) });
    await r.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: "im1", agents: [{ name: "Juno", newName: "Juno 2", conversations: 3, messages: 41, notes: 6, dataBytes: 12_000_000, browser: true, raised: { sudo: true, web: true, browser: true, diskGb: 40, vaultGrants: 2 } },
        { name: "<i>Kit</i>", conversations: 1, messages: 5, notes: 0, dataBytes: 0, browser: false, raised: {} }],
      rooms: [{ title: "Launch", agents: 2, linked: true }], vaultEntries: 2, people: 0, schedules: 3, warnings: ["browser_signins", "vault", "names_changed"],
    }) });
  });
  await page.route("**/api/imports/im1/apply", (r: Route) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ agents: [], rooms: 1, messages: 46, vaultEntries: 2, schedulesPaused: 3 }) }));
  await page.route("**/api/imports/im1", async (r: Route) => { if (r.request().method() === "DELETE") seen.deletes.push("im1"); await r.fulfill({ status: 204 }); });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`export and import in Settings at ${w}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const made = await request.post("/api/agents", { data: { name: `Juno${w}`, providerId: "fake" }, headers: { [CSRF]: csrf } });
    expect(made.status()).toBe(201);
    const juno = (await made.json()) as { id: string };
    const seen = { exports: [] as unknown[], previews: [] as unknown[], uploads: 0, deletes: [] as string[] };
    await mockRoutes(page, seen);
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    // The real session has features.exports since slice 2 (backend-dev, 4a0d357a): the section is listed. With the flag off it
    // isn't. The routes stay mocked here (the full flow on the real routes is frontend-dev's follow-up).
    await page.goto(`${srv.base()}/settings`);
    await expect(page.getByTestId("settings-nav")).toBeVisible();
    await expect(page.getByTestId("settings-nav-export")).toHaveCount(1);
    const flag = async (on: boolean) => {
      await page.unroute("**/api/session");
      await page.route("**/api/session", async (r: Route) => {
        const res = await r.fetch();
        const body = (await res.json()) as { features?: Record<string, unknown> };
        await r.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), exports: on } } });
      });
    };
    await flag(false);
    await page.goto(`${srv.base()}/settings`);
    await expect(page.getByTestId("settings-nav")).toBeVisible();
    await expect(page.getByTestId("settings-nav-export")).toHaveCount(0);
    await flag(true);
    await page.goto(`${srv.base()}/settings/export`);
    const section = page.getByTestId("export-section");
    await expect(section).toBeVisible();
    await expect(page.getByTestId("export-needs-2fa")).toHaveCount(0);

    // Export: one agent, both extras with their warnings, the passphrase twice.
    await page.getByTestId("export-open").click();
    await page.locator(`[data-testid="export-agent"][data-agent="${juno.id}"]`).check();
    await page.getByTestId("export-browser").check();
    await page.getByTestId("export-vault").check();
    await expect(page.getByTestId("export-browser-warn")).toContainText("signed in as your agents");
    await expect(page.getByTestId("export-vault-warn")).toContainText("holds these passwords");
    await page.getByTestId("export-pass").fill(PASS);
    await expect(page.getByTestId("export-start")).toBeDisabled();
    await page.getByTestId("export-pass-again").fill(PASS);
    await expect(page.getByTestId("export-start")).toBeEnabled();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("export-card").screenshot({ path: test.info().outputPath(`d131-export-${w}.png`) });
    await page.getByTestId("export-start").click();
    await expect(page.getByTestId("export-running")).toBeVisible();
    await expect(page.getByTestId("export-progress")).toBeVisible();
    await expect(page.getByTestId("export-ready")).toBeVisible({ timeout: 10_000 });
    expect(seen.exports).toEqual([{ scope: { kind: "agents", agentIds: [juno.id] }, browser: true, vault: true, passphrase: PASS }]);
    const dl = page.getByTestId("export-download");
    expect(await dl.getAttribute("href")).toBe("/api/exports/ex1/file");
    // A plain link starts a download (a link's download isn't routed through page.route, so the file itself waits for slice 2's
    // real route; here it's the link and that the browser downloads from it).
    const download = page.waitForEvent("download");
    await dl.click();
    expect((await download).url()).toMatch(/\/api\/exports\/ex1\/file$/);
    await expect(page.getByTestId("export-sha")).toHaveText("3f".repeat(32));
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("export-card").screenshot({ path: test.info().outputPath(`d131-ready-${w}.png`) });

    // Import: upload, a wrong passphrase, then the right one.
    await page.getByTestId("import-open").click();
    await page.getByTestId("import-file").setInputFiles({ name: "orcie-export.orcie", mimeType: "application/octet-stream", buffer: Buffer.from("orcie-bundle\n{}\n") });
    await page.getByTestId("import-pass").fill("not the passphrase");
    await page.getByTestId("import-open-preview").click();
    await expect(page.getByTestId("import-error")).toHaveText("That passphrase doesn't open this file, or the file is damaged.");
    await expect(page.getByTestId("import-pass")).toHaveValue("");
    await page.getByTestId("import-pass").fill(PASS);
    await page.getByTestId("import-open-preview").click();
    const preview = page.getByTestId("import-preview");
    await expect(preview).toBeVisible();
    const agentsShown = page.getByTestId("import-agent");
    await expect(agentsShown.first()).toContainText("Juno will be called Juno 2");
    await expect(agentsShown.nth(1)).toContainText("<i>Kit</i>"); // as typed, not markup
    expect(await agentsShown.nth(1).locator("i").count()).toBe(0);
    await expect(page.getByTestId("import-raised")).toHaveText("Turns on: sudo, 2 vault passwords, web access, the browser, a 40 GB disk");
    await expect(page.getByTestId("import-room")).toContainText("linked");
    await expect(page.getByTestId("import-warning")).toHaveCount(3);
    await expect(page.getByTestId("import-apply")).toHaveText("Import 2 agents");
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("import-card").screenshot({ path: test.info().outputPath(`d131-preview-${w}.png`) });
    await page.getByTestId("import-apply").click();
    await expect(page.getByTestId("import-done")).toContainText("paused");
    await page.getByTestId("import-card").screenshot({ path: test.info().outputPath(`d131-done-${w}.png`) });

    // Cancel deletes an upload.
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByTestId("import-open").click();
    await page.getByTestId("import-file").setInputFiles({ name: "again.orcie", mimeType: "application/octet-stream", buffer: Buffer.from("x") });
    await expect(page.getByTestId("import-pass")).toBeVisible();
    await page.getByTestId("import-cancel").click();
    await expect.poll(() => seen.deletes).toContain("im1");

    // The passphrase reached only the two request bodies: no storage, no URL.
    const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href + document.body.innerHTML);
    expect(kept).not.toContain(PASS);
    expect(seen.uploads).toBe(2);
  });
}
