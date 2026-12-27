import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Rooms a11y [automapal-orcie-fe-3]: a room and its header member list, at 1280 and 390, in English and 简体中文, by keyboard.
// The member list's summary is named by the words it shows, Escape closes the list onto its summary, each Profile button names
// its member, the profile editor takes focus when it opens and gives it back to the member list when it closes, and nothing
// scrolls sideways. On a phone (≤ 480 px) the member list is hidden by design, so only the page checks run there.
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice) and must have 0 violations.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tag = Math.random().toString(36).slice(2, 7);

const TEXT = {
  en: { members: "2 members", profile: (n: string) => `Profile ${n}` },
  "zh-CN": { members: "2 位成员", profile: (n: string) => `资料 ${n}` },
} as const;

let roomId = "";
const names = [`ada-long-name-for-wrapping-${tag}`, `bo-${tag}`];
test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const headers = { "x-csrf-token": s.csrfToken };
  const ids: string[] = [];
  for (const name of names) {
    const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
    expect(r.status()).toBe(201);
    ids.push(((await r.json()) as { id: string }).id);
  }
  const r = await request.post("/api/rooms", { data: { title: `launch planning room with a long title ${tag}`, agentIds: ids }, headers });
  expect(r.status()).toBeLessThan(300);
  roomId = ((await r.json()) as { id: string }).id;
});

for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  test(`room header member list (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.goto(`/c/${roomId}`);
    await expect(page.getByTestId("composer-input")).toBeVisible();
    await axeClean(page, "room");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const stack = page.getByTestId("member-stack");
    if (width <= 480) { await expect(stack).toBeHidden(); return; }

    const t = TEXT[locale];
    await expect(stack).not.toHaveAttribute("aria-label");
    await expect(stack).toHaveAccessibleName(t.members);
    // Keyboard: Enter opens the list, Escape closes it and leaves focus on the summary.
    await stack.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("member-menu")).toHaveAttribute("open", "");
    await expect(page.getByTestId("member-row")).toHaveCount(2);
    await axeClean(page, "member list open");
    const buttons = page.getByTestId("member-profile");
    for (const [i, n] of names.entries()) await expect(buttons.nth(i)).toHaveAccessibleName(t.profile(n));
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("member-menu")).not.toHaveAttribute("open", "");
    expect(await focused(page)).toBe("member-stack");

    // Profile from the list: focus moves to the editor's title, and Cancel returns it to the member list.
    await page.keyboard.press("Enter");
    await buttons.first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("profile-form")).toBeVisible();
    await expect(page.getByTestId("profile-form").locator("h1")).toBeFocused();
    await axeClean(page, "profile editor");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("form-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("profile-form")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("member-stack");
  });
}

// Rooms list + Create room [automapal-orcie-fe-3]: the list and the form pass axe and do not scroll sideways; the name is
// described by its hint and marked invalid while too long; a failed Create says why (described on the name) and keeps focus
// on Create; Cancel gives focus back to "+"; an unread badge is hidden from screen readers and said with its word instead.
const UNREAD = { en: /^, \d+ unread$/, "zh-CN": /^，\d+ 条未读$/ } as const;
for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  test(`rooms list and create room (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.goto("/");
    const plus = page.getByTestId("new-room");
    await expect(plus).toBeVisible();
    await axeClean(page, "rooms list");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    for (const row of await page.locator('[data-testid="conversation-item"][data-unread="true"]').all()) {
      await expect(row.locator(".badge")).toHaveAttribute("aria-hidden", "true");
      await expect(row.getByTestId("row-unread-sr")).toHaveText(UNREAD[locale]);
    }

    await plus.focus();
    await page.keyboard.press("Enter");
    const name = page.getByTestId("room-title");
    await expect(name).toBeFocused();
    await axeClean(page, "create room");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const why = page.getByTestId("room-create-why");
    await expect(name).toHaveAttribute("aria-describedby", (await why.getAttribute("id"))!);
    await expect(name).not.toHaveAttribute("aria-invalid");
    await name.fill("x".repeat(200));
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await axeClean(page, "name too long");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await name.fill(`a11y room ${tag}`);
    await expect(name).not.toHaveAttribute("aria-describedby");
    await page.route("**/api/rooms", (r) => r.request().method() === "POST" ? r.fulfill({ status: 500, json: { error: "boom" } }) : r.fallback());
    await page.getByTestId("room-create").focus();
    await page.keyboard.press("Enter");
    const error = page.getByTestId("form-error");
    await expect(error).toBeVisible();
    await expect(name).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect.poll(() => focused(page)).toBe("room-title");
    await axeClean(page, "create failed");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // Focus is on the name field now; Tab from it reaches the agent checkboxes, so go to Cancel directly.
    await page.getByTestId("form-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(name).toBeHidden();
    await expect.poll(() => focused(page)).toBe("new-room");
  });
}
