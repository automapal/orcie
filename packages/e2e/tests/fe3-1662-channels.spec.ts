// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §9, §11): Settings → Plugins → plugin → Channels, and the
// room header's channel badge, at 1280 and 390 px in en and zh-CN, by keyboard. The plugin and channel routes are mocked as the design
// proposes them (slice 2 isn't merged); the room and its agent are real. Add a binding: focus starts on the first agent (#2089, #2035 §15.1), an empty submit says
// the first problem, a good one shows the pairing code once and clears the secret, Done puts focus back on Add. Revoke asks in place.
// The room badge names the group. Nothing scrolls sideways and axe (ORCIE_AXE) finds nothing at each step.
import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const CANARY = "canary-fe3-1662-bot-token";
const B1 = "1".repeat(32), B2 = "2".repeat(32);
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, scope: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  const leaked = await page.evaluate((c) => [document.documentElement.outerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage)]
    .concat([...document.querySelectorAll("input")].map((i) => i.value)).some((s) => s.includes(c)), CANARY);
  expect(leaked, `${label}: secret value in the page`).toBe(false);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ include: [[sel]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  }, scope);
  expect(v, `${label}: axe`).toEqual([]);
}
const srv = ownServer("fe3-1662c");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

// QA-1 #7729: each binding's actions sit on one line, so the row stays one line tall and no button is clipped; scrolled to the
// end of the table's box, every button is on screen.
async function actionsOnOneLine(rows: Locator, box: Locator, width: number, tag: string) {
  const got = await rows.evaluateAll((trs) => trs.map((t) => {
    const btns = [...t.querySelectorAll(".plugins-channel-actions > button")] as HTMLElement[];
    return { h: Math.round(t.getBoundingClientRect().height), tops: new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top))).size,
      clipped: btns.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.dataset.testid), n: btns.length };
  }));
  for (const g of got) {
    expect(g.n, `${tag}: action buttons`).toBeGreaterThan(1);
    expect(g.tops, `${tag}: actions on one line`).toBe(1);
    expect(g.h, `${tag}: binding row height`).toBeLessThanOrEqual(60);
    expect(g.clipped, `${tag}: clipped buttons`).toEqual([]);
  }
  await box.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  const off = await rows.locator(".plugins-channel-actions > button").evaluateAll((bs, w) => bs.map((b) => b.getBoundingClientRect())
    .filter((r) => r.left < 0 || r.right > w).map((r) => `${Math.round(r.left)}..${Math.round(r.right)}`), width);
  expect(off, `${tag}: buttons off screen at the end of the scroll`).toEqual([]);
  await box.evaluate((e) => { e.scrollLeft = 0; });
}

for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`channels by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(45_000);
  const tag = `${lang} ${width}`;
  const { request, csrf, cookies } = await srv.owner();
  const h = { "x-csrf-token": csrf };
  const made = await request.post(`${srv.base()}/api/rooms`, { data: { title: `Support ${tag}`, agentIds: ["echo"] }, headers: h });
  expect(made.ok(), "room made").toBe(true);
  const roomId = ((await made.json()) as { id: string }).id;
  const plugin = { id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Example", badge: "verified", state: "running", signInOnly: 0,
    grants: { ports: { channels: [{ id: "team", label: "Team chat", secrets: [{ name: "BOT", label: "Bot token", hosts: ["chat.example"] }] }] },
      net: ["chat.example"], secrets: [], people: [] }, slots: [] };
  const bind = (bindingId: string, groupLabel: string, state: string) => ({ bindingId, channelId: "team", groupLabel, conversationId: roomId,
    agentId: "echo", grant: "discuss", senders: "all", state, deliveredToday: 2, refusedToday: 0, rules: [], createdAt: "2026-12-01T00:00:00.000Z",
    ...(state === "pairing" ? { pairExpiresAt: new Date(Date.now() + 600_000).toISOString() } : {}) });
  let bindings = [bind(B1, "G1 sales", "on")];
  const adds: Record<string, unknown>[] = [], revokes: string[] = [];
  await page.route("**/api/plugins", (r: Route) => r.fulfill({ json: { docker: true, plugins: [plugin] } }));
  await page.route(/\/api\/plugins\/bridge\/channels.*$/, (r: Route) => {
    const q = r.request(), path = new URL(q.url()).pathname, m = q.method();
    if (path.endsWith("/channels") && m === "GET") return r.fulfill({ json: { tenants: ["T1"], bindings, audit: [], refusesGuests: [] } });
    if (path.endsWith("/channels/bindings") && m === "POST") {
      const body = q.postDataJSON() as Record<string, unknown>; adds.push(body);
      const b = bind(B2, String(body.groupLabel), "pairing"); bindings = [...bindings, b];
      return r.fulfill({ json: { binding: b, code: "orcie-ABCDEFGH", expiresAt: b.pairExpiresAt } });
    }
    const del = path.match(/\/channels\/bindings\/([0-9a-f]{32})$/);
    if (del && m === "DELETE") { revokes.push(del[1]!); bindings = bindings.filter((b) => b.bindingId !== del[1]); return r.fulfill({ status: 204, body: "" }); }
    return r.fulfill({ status: 404, json: { error: "unmocked" } });
  });
  await page.route(/\/api\/conversations\/[^/]+\/channels$/, (r: Route) => r.fulfill({ json: { channels: bindings.map((b) =>
    ({ bindingId: b.bindingId, pluginId: "bridge", pluginName: "Chat bridge", groupLabel: b.groupLabel, state: b.state })) } }));
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const row = page.locator('[data-testid="plugins-row"][data-plugin="bridge"]');
  await row.getByTestId("plugins-settings").focus();
  await page.keyboard.press("Enter");
  const ch = row.getByTestId("plugins-channels");
  const tr = ch.getByTestId("plugins-channel-binding");
  await expect(tr).toHaveCount(1);
  await expect(tr.getByTestId("plugins-channel-state")).toHaveAttribute("data-state", "on");
  await check(page, `${tag} list`, '[data-testid="plugins-channels"]');
  // QA-1 #7644: no header breaks inside a word (one line box each); at 390 px the table scrolls in its own box, a named region.
  const lines = await ch.locator(".plugins-channel-table th").evaluateAll((ths) => ths.map((t) => { const r = document.createRange(); r.selectNodeContents(t);
    const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top))); return tops.size; }));
  expect(lines.every((n) => n <= 1), `${tag}: headers on one line ${lines}`).toBe(true);
  const box = ch.getByTestId("plugins-channel-scroll");
  if (width === 390) {
    await expect(box).toHaveAttribute("role", "region");
    await expect(box).toHaveAttribute("tabindex", "0");
  }
  await actionsOnOneLine(tr, box, width, `${tag} list`);

  // Add a binding by keyboard.
  await ch.getByTestId("plugins-channel-add").focus();
  await page.keyboard.press("Enter");
  await check(page, `${tag} add form`, '[data-testid="plugins-channels"]', "binding-agent");
  await ch.getByTestId("plugins-channel-add-submit").focus();
  await page.keyboard.press("Enter");
  await expect(ch.getByTestId("plugins-channel-add-problem")).toBeVisible();
  await expect(ch.getByTestId("plugins-channel-label")).toHaveAttribute("aria-invalid", "true");
  await check(page, `${tag} add problem`, '[data-testid="plugins-channels"]');
  expect(adds).toEqual([]);
  // #2089: no room or agent select; ticked agents join the room pairing makes.
  await ch.locator('[data-testid="binding-agent"][data-id="echo"]').check();
  await ch.getByTestId("plugins-channel-label").fill("G2 support");
  await ch.getByTestId("plugins-channel-secret").fill(CANARY);
  await ch.getByTestId("plugins-channel-add-submit").focus();
  await page.keyboard.press("Enter");
  await expect(ch.getByTestId("plugins-channel-code")).toHaveText("orcie-ABCDEFGH");
  expect(adds).toHaveLength(1);
  expect(adds[0]).toMatchObject({ channelId: "team", agentIds: ["echo"], groupLabel: "G2 support", secrets: { BOT: CANARY } });
  await expect(tr).toHaveCount(2);
  await actionsOnOneLine(tr, ch.getByTestId("plugins-channel-scroll"), width, `${tag} pairing`);
  await check(page, `${tag} code`, '[data-testid="plugins-channels"]', "plugins-channel-made-done");
  await page.keyboard.press("Enter");
  await expect(ch.getByTestId("plugins-channel-made")).toHaveCount(0);
  await check(page, `${tag} done`, '[data-testid="plugins-channels"]', "plugins-channel-add");

  // Revoke asks in place: Esc keeps it, Revoke drops it.
  const first = tr.filter({ hasText: "G1 sales" });
  const wide = await box.evaluate((e) => e.scrollWidth);
  await first.getByTestId("plugins-channel-revoke").focus();
  await page.keyboard.press("Enter");
  await check(page, `${tag} revoke ask`, '[data-testid="plugins-channels"]', "plugins-channel-revoke-no");
  // QA-1 #7684: the confirm wraps in a row under the binding; the table keeps its width and Disconnect is on screen.
  expect(await box.evaluate((e) => e.scrollWidth), `${tag}: table width with the confirm open`).toBeLessThanOrEqual(wide + 2);
  await box.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  for (const id of ["plugins-channel-revoke-yes", "plugins-channel-revoke-no"]) {
    const bb = (await ch.getByTestId(id).boundingBox())!;
    expect(bb.x >= 0 && bb.x + bb.width <= width, `${tag}: ${id} on screen ${bb.x} ${bb.width}`).toBe(true);
  }
  await box.evaluate((e) => { e.scrollLeft = 0; });
  await page.keyboard.press("Escape");
  await expect(ch.getByTestId("plugins-channel-revoke-confirm")).toHaveCount(0);
  await expect.poll(() => focusedId(page)).toBe("plugins-channel-revoke");
  await page.keyboard.press("Enter");
  await ch.getByTestId("plugins-channel-revoke-yes").focus();
  await page.keyboard.press("Enter");
  await expect(tr).toHaveCount(1);
  expect(revokes).toEqual([B1]);

  // The room header names the group that's left.
  await page.goto(`${srv.base()}/c/${roomId}`);
  const badge = page.getByTestId("room-channel-badge");
  await expect(badge).toContainText("G2 support");
  // QA-1 #7644: the badge never takes the header: the title keeps room and "1 member" stays on one line.
  expect((await page.getByTestId("chat-title-name").boundingBox())!.width, `${tag}: title width`).toBeGreaterThan(60);
  const count = page.getByTestId("conversation-status").locator(".subtitle-line");
  expect(await count.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e);
    return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; }), `${tag}: member count on one line`).toBe(1);
  await expect(badge).toHaveAttribute("title", /G2 support/);
  // QA-1 #7796 [automapal-orcie-fe-3]: the badge's whole text shows, never cut to an ellipsis: on one line beside the title at 1280,
  // a line of its own under it at 390 (words may wrap there), and on screen either way.
  const bx = await badge.evaluate((e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e), g = document.createRange(); g.selectNodeContents(e);
    const t = document.querySelector('[data-testid="chat-title-name"]')!.getBoundingClientRect();
    return { cutX: e.scrollWidth > e.clientWidth + 1, cutY: e.scrollHeight > e.clientHeight + 1, ellipsis: s.textOverflow === "ellipsis" && s.overflow !== "visible",
      left: r.left, right: r.right, lines: new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size, below: r.top >= t.bottom - 1 }; });
  expect(bx.cutX || bx.cutY || bx.ellipsis, `${tag}: badge text cut ${JSON.stringify(bx)}`).toBe(false);
  expect(bx.left >= 0 && bx.right <= width, `${tag}: badge on screen ${bx.left} ${bx.right}`).toBe(true);
  if (width === 1280) expect([bx.lines, bx.below], `${tag}: badge one line beside the title`).toEqual([1, false]);
  else expect(bx.below, `${tag}: badge on its own line under the title`).toBe(true);
  // #7823 [automapal-orcie-fe-3]: Tab through the header goes the way it reads (WCAG 2.4.3): row by row, left to right in a row.
  const tabs = await page.locator("header.chat-header").evaluate((h) => [...h.querySelectorAll<HTMLElement>("button, summary, a[href], [tabindex]:not([tabindex='-1'])")]
    .filter((e) => e.offsetParent !== null && !e.closest("[hidden], details:not([open]) > :not(summary)"))
    .map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.testid ?? e.className, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) }; }));
  for (let i = 1; i < tabs.length; i++) {
    const a = tabs[i - 1]!, b = tabs[i]!, sameRow = b.top < a.bottom && a.top < b.bottom;
    expect(sameRow ? b.left >= a.left : b.top >= a.bottom, `${tag}: Tab ${a.id} then ${b.id} ${JSON.stringify(tabs)}`).toBe(true);
  }
  await badge.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("room-channels-panel")).toBeVisible();
  const pb = (await page.getByTestId("room-channels-panel").boundingBox())!;
  expect(pb.x >= 0 && pb.x + pb.width <= width, `${tag}: panel on screen ${pb.x} ${pb.width}`).toBe(true);
  await check(page, `${tag} room badge`, '[data-testid="room-channels"]');
});
