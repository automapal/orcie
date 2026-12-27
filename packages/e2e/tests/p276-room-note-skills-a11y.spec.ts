import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #276 [automapal-orcie-fe-3] a11y pass on the room note (room menu) and Settings → Skills. An axe-core run (WCAG 2.0/2.1/2.2
// A/AA + best-practice) over the open room menu (with a valid and a refused note) and over Settings → Skills (load error and
// list) found 0 violations in en and zh-CN at 1280 and 390, light and dark. These specs lock in the keyboard path, the
// button names, the save status and 390 px reflow.

const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  return e?.getAttribute("data-testid") ?? e?.tagName.toLowerCase() ?? "(none)";
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Presses Tab (or Shift+Tab, back) until the control with this test id has focus; returns the stops on the way. */
async function tabTo(page: Page, testId: string, max = 80, back = false): Promise<string[]> {
  const path: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    const f = await focused(page);
    path.push(f);
    if (f === testId) return path;
  }
  throw new Error(`${testId} can't be reached with Tab; focus went: ${path.join(" → ")}`);
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [1280, 390] as const) {
  const zh = locale === "zh-CN";
  const L = zh ? { save: "保存备注", saved: "备注已保存。", purpose: "保存用途" } : { save: "Save note", saved: "Note saved.", purpose: "Save purpose" };
  test(`room note by keyboard only at ${locale}-${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const s = await signInAsOwner(page.request);
    const made = await page.request.post("/api/rooms", { data: { title: `Note a11y ${Date.now().toString(36)}`, agentIds: ["echo"] }, headers: { [CSRF]: s.csrfToken } });
    expect(made.status()).toBe(201);
    const room = (await made.json()) as { id: string };
    await page.goto(`/c/${room.id}`);
    await expect(page.getByTestId("room-menu")).toBeVisible();
    // No clicks and no .focus(): Tab reaches the menu button, Enter opens it.
    // [automapal-orcie-fe-3] The way in does not cross the sidebar, whose length depends on how many rooms other specs made on the
    // shared server (in full runs the walk ran out in conversation-item × 20+): the first Tab is the skip link (#463), Enter
    // puts focus in the message box, and Shift+Tab walks back up the chat to the menu button in the header.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo(page, "skip-to-composer", 3);
    await page.keyboard.press("Enter");
    await expect(page.locator("main .mbox-input")).toBeFocused();
    await tabTo(page, "room-menu", 30, true);
    await page.keyboard.press("Enter");
    const panel = page.getByTestId("room-menu-panel");
    await expect(panel).toBeVisible();
    // Name, Purpose, Note in reading order; the disabled Rename and Save buttons are skipped.
    expect((await tabTo(page, "room-note", 5)).join(" → ")).toBe("room-rename → room-purpose → room-note");
    // The two Save buttons say what each one saves.
    await expect(page.getByTestId("room-purpose-save")).toHaveAccessibleName(L.purpose);
    await page.keyboard.type("Reply briefly.");
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("room-note-save");
    await expect(page.getByTestId("room-note-save")).toHaveAccessibleName(L.save);
    // Enter saves, the status says so, and focus goes back to the note rather than the page.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("room-note-status")).toHaveText(L.saved);
    await expect(page.getByTestId("room-note")).toBeFocused();
    await expect(page.getByTestId("room-note-save")).toBeDisabled();
    // The next edit quiets the status.
    await page.keyboard.type(" Thanks.");
    await expect(page.getByTestId("room-note-status")).toHaveText("");
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId("room-menu")).toBeFocused();
  });
}

// Settings → Skills: the test server has no Claude Code setup, so the lists are fed from here.
const long = "Reviews a pull request end to end: reads the diff, runs the tests, checks the docs and the changelog, and writes one comment per finding with a suggested fix and a link to the line it is about.";
async function mockSkills(page: Page) {
  // echo is shown as a container agent on the Claude Code runner, so the skills list loads.
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/local\/skills(\?|$)/, (r: Route) => r.fulfill({ json: {
    skills: [
      { name: "review-pr", source: { kind: "user" }, description: long, files: 3, bytes: 5120 },
      { name: "deploy", source: { kind: "plugin", plugin: "ops-tools" }, description: "Ships it", files: 1, bytes: 900 },
    ],
    picked: [], folders: [],
  } }));
  await page.route(/\/api\/local\/mcp(\?|$)/, (r: Route) => r.fulfill({ json: {
    servers: [{ name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } }],
    connectors: [],
  } }));
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [1280, 390] as const) {
  const zh = locale === "zh-CN";
  test(`Settings → Skills by keyboard only at ${locale}-${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: 844 });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await mockSkills(page);
    await page.goto("/settings/skills");
    const row = page.locator('[data-testid="skills-settings-row"][data-name="review-pr"]');
    const more = row.getByTestId("skills-settings-desc-more");
    await expect(more).toBeVisible();
    // The rows are static text: from the heading, the next Tab stop is the Show more on the cut description.
    await page.getByTestId("skills-settings-heading").focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("skills-settings-desc-more");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    const shut = (await row.getByTestId("skills-settings-desc").boundingBox())!.height;
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(more).toBeFocused();
    expect((await row.getByTestId("skills-settings-desc").boundingBox())!.height).toBeGreaterThan(shut);
    await page.keyboard.press("Space");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}
