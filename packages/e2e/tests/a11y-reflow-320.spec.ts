import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #463: reflow at 320 px (1280 at 400% zoom, WCAG 1.4.10). Every owner screen and dialog must fit 320 px wide without
// sideways scrolling; long names, room titles, URLs and code blocks are set up so the check can't pass on short data.
// Code blocks scroll inside their own box, which the page's scrollWidth already allows: only the page must not scroll sideways.
// Author: automapal-orcie-fe-3.

const SECTIONS = ["account", "providers", "agents", "browser", "safety", "connections", "external", "usage", "export", "system"];
type Ids = { room: string; hrDm: string; echoDm: string };
type Case = { name: string; path: string | ((ids: Ids) => string); open?: (page: Page) => Promise<void> };
const click = (id: string) => async (page: Page) => { await page.getByTestId(id).first().click(); await page.waitForTimeout(500); };
const CASES: Case[] = [
  { name: "home", path: "/" },
  { name: "room", path: (i) => `/c/${i.room}` },
  { name: "dm-echo", path: (i) => i.echoDm },
  { name: "dm-hr", path: (i) => i.hrDm },
  { name: "settings", path: "/settings" },
  ...SECTIONS.map((s) => ({ name: `settings-${s}`, path: `/settings/${s}` })),
  { name: "settings-two-factor", path: "/settings/two-factor" },
  { name: "settings-passwords", path: "/settings/passwords" },
  { name: "people", path: "/people" },
  { name: "org", path: "/org" },
  { name: "tasks", path: "/tasks" },
  { name: "reminders", path: "/reminders" },
  { name: "audit", path: "/audit" },
  { name: "needs", path: "/needs" },
  { name: "dlg-hire", path: "/", open: click("hire-top") },
  { name: "dlg-new-room", path: "/", open: click("new-room") },
  { name: "dlg-add-external", path: "/", open: click("external-add") },
  { name: "dlg-quick-switch", path: "/", open: async (p) => { await p.keyboard.press("Control+k"); await p.waitForTimeout(500); } },
  { name: "dlg-agent-menu", path: (i) => i.echoDm, open: click("agent-menu") },
  { name: "dlg-limits", path: (i) => i.echoDm, open: async (p) => { await click("agent-menu")(p); await click("menu-limits")(p); } },
  { name: "dlg-resources", path: (i) => i.echoDm, open: async (p) => { await click("agent-menu")(p); await click("menu-resources")(p); } },
  { name: "dlg-profile", path: (i) => i.echoDm, open: click("edit-profile") },
  { name: "dlg-room-agents", path: (i) => `/c/${i.room}`, open: click("room-agents") },
  { name: "dlg-room-menu", path: (i) => `/c/${i.room}`, open: click("room-menu") },
  { name: "dlg-org-edit", path: "/org", open: click("org-edit") },
  { name: "dlg-task-add", path: "/tasks", open: click("task-add-open") },
];

const LONG_AGENT = "Screen check agent with a long name abcd";
const LONG_ROOM = "quarterly-planning-with-the-whole-launch-team-and-friends";
let ids: Ids;

test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const agents = ((await (await request.get("/api/agents")).json()) as { agents: { id: string; name?: string; role?: string; dmId: string }[] }).agents;
  const convs = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title?: string }[] }).conversations;
  const H = { [CSRF]: s.csrfToken };
  if (!agents.some((a) => a.name === LONG_AGENT)) {
    const r = await request.post("/api/agents/external", { data: { name: LONG_AGENT }, headers: H });
    expect(r.status(), await r.text()).toBe(201);
  }
  let room = convs.find((c) => c.title === LONG_ROOM)?.id;
  if (!room) {
    const r = await request.post("/api/rooms", { data: { title: LONG_ROOM, agentIds: ["echo"] }, headers: H });
    expect(r.ok(), await r.text()).toBe(true);
    room = ((await r.json()) as { id: string }).id;
    const echoDm = agents.find((a) => a.id === "echo")!.dmId;
    const text = "See https://example.com/a/very/long/path/that/does/not/break/anywhere/at/all/0123456789abcdef0123456789abcdef and\n```\nconst aVeryLongLineOfCodeThatShouldScrollInsideItsOwnBoxNotThePage = someFunction(argumentOne, argumentTwo);\n```\nSupercalifragilisticexpialidociousSupercalifragilisticexpialidocious";
    for (const c of [room, echoDm]) await request.post(`/api/conversations/${c}/messages`, { data: { text, clientMessageId: `reflow-${c}` }, headers: H });
    await request.post("/api/tasks", { data: { agentId: "echo", title: "Write the quarterly planning summary for the whole launch team, with every number checked twice", text: "Details: https://example.com/a/very/long/path/that/does/not/break/anywhere/at/all/0123456789abcdef" }, headers: H });
  }
  ids = { room, hrDm: `/c/${agents.find((a) => a.role === "hr")!.dmId}`, echoDm: `/c/${agents.find((a) => a.id === "echo")!.dmId}` };
});

/** The page's own width and any content sticking out past the right edge (a fixed layer doesn't add to the page's scroll). */
const sideways = (page: Page) => page.evaluate(() => {
  const vw = window.innerWidth;
  const label = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}${typeof el.className === "string" && el.className ? "." + el.className.split(" ")[0] : ""}`;
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    const b = el.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) continue;
    if (b.right <= vw + 1 && b.left >= -1) continue;
    if (getComputedStyle(el).position === "fixed") continue;
    // Inside a box that scrolls or clips sideways (a code block), content may be wider than its box: the page still fits.
    let clipped = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(p).overflowX)) { clipped = true; break; }
    }
    if (clipped) continue;
    const p = el.parentElement;
    if (p && p !== document.body) { const pb = p.getBoundingClientRect(); if (pb.right > vw + 1 || pb.left < -1) continue; }
    out.push(`${label(el)} spans ${Math.round(b.left)}..${Math.round(b.right)}`);
  }
  return { pageWidth: document.documentElement.scrollWidth, vw, out };
});

for (const c of CASES) {
  test(`${c.name} fits 320 px without sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await signInAsOwner(page.request);
    await page.goto(typeof c.path === "string" ? c.path : c.path(ids));
    await expect(page.locator("#root > *").first()).toBeVisible();
    await page.waitForTimeout(1000);
    if (c.open) await c.open(page);
    const r = await sideways(page);
    expect(r.pageWidth, `the page is ${r.pageWidth} px wide in a ${r.vw} px viewport`).toBeLessThanOrEqual(r.vw + 1);
    expect(r.out, "content past the viewport edge").toEqual([]);
  });
}
