import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// #463 a11y [automapal-orcie-fe-3]: closing a dialog (Esc) puts focus back on the control that opened it, or on the agent
// menu's button when the opener was an item in that menu. Before the fix, focus fell to <body> on every one of these, so a
// keyboard or screen-reader user had to Tab from the top of the page again (WCAG 2.4.3).
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el && el !== document.body ? (el.getAttribute("data-testid") ?? el.tagName.toLowerCase()) : "body";
});
const click = async (page: Page, id: string) => { await page.getByTestId(id).first().click(); await page.waitForTimeout(300); };

let room: string;
async function roomId(request: APIRequestContext): Promise<string> {
  const s = await signInAsOwner(request);
  const convs = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title?: string }[] }).conversations;
  let id = convs.find((c) => c.kind === "room" && c.title === "a11y focus room")?.id;
  if (!id) {
    const r = await request.post("/api/rooms", { data: { title: "a11y focus room", agentIds: ["echo"] }, headers: { [CSRF]: s.csrfToken } });
    expect(r.ok(), await r.text()).toBe(true);
    id = ((await r.json()) as { id: string }).id;
  }
  return id!;
}

test.beforeAll(async ({ request }) => { room = await roomId(request); });

const CASES: { name: string; path: () => string; open: (p: Page) => Promise<void>; back: string; modal?: boolean }[] = [
  { name: "Resources", path: () => `/c/${ECHO_DM}`, open: async (p) => { await click(p, "agent-menu"); await click(p, "menu-resources"); }, back: "agent-menu" },
  { name: "Limits", path: () => `/c/${ECHO_DM}`, open: async (p) => { await click(p, "agent-menu"); await click(p, "menu-limits"); }, back: "agent-menu" },
  { name: "Add an external agent", path: () => "/", open: async (p) => { await click(p, "external-add"); }, back: "external-add" },
  { name: "Org chart edit", path: () => "/org", open: async (p) => { await click(p, "org-edit"); }, back: "org-edit" },
  { name: "Quick switch (Ctrl+K)", path: () => "/", open: async (p) => { await p.getByTestId("new-room").first().focus(); await p.keyboard.press("Control+k"); await p.waitForTimeout(300); }, back: "new-room" },
  { name: "Tasks: Add a task", path: () => "/tasks", open: async (p) => { await click(p, "task-add-open"); }, back: "task-add-open", modal: false },
];
for (const c of CASES) {
  test(`closing ${c.name} returns focus to ${c.back}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(c.path());
    await expect(page.locator("#root > *").first()).toBeVisible();
    await page.waitForTimeout(600);
    await c.open(page);
    if (c.modal !== false) await expect(page.locator("[aria-modal=true]")).toBeVisible();
    if (c.back === "task-add-open") await expect(page.getByTestId("task-add-agent")).toBeVisible();
    await page.keyboard.press("Escape");
    if (c.modal !== false) await expect(page.locator("[aria-modal=true]")).toHaveCount(0);
    if (c.back === "task-add-open") await expect(page.getByTestId("task-add-form")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe(c.back);
  });
}

test("closing the agent menu from an item returns focus to its button", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.locator("#root > *").first()).toBeVisible();
  await page.waitForTimeout(600);
  await click(page, "agent-menu");
  await page.locator("[role=menuitem]").first().focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("[role=menu]")).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe("agent-menu");
});

test("closing the room menu from a field returns focus to its button", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/c/${room}`);
  await expect(page.locator("#root > *").first()).toBeVisible();
  await page.waitForTimeout(600);
  await click(page, "room-menu");
  await expect(page.getByTestId("room-menu-panel")).toBeVisible();
  await page.getByTestId("room-rename").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("room-menu-panel")).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe("room-menu");
});
