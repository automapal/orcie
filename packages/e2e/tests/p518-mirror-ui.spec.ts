import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #518: the mirror's bar is a compact one-line notice and its add/remove/leave controls open from the room-header menu
// item "Agents in this room…". en + zh-CN, 1280 and 390, no standing button row above the composer. [automapal-orcie-fe-4]
const WORDS = {
  en: { line: "Shared room from Acme", hint: "Add your agents from ⋯ → Agents in this room…", menu: "Shared room controls", item: "Agents in this room…", title: "Agents in this room", host: "Agents from Acme", add: "Add my agent", leave: "Leave" },
  "zh-CN": { line: "来自 Acme 的共享房间", hint: "从 ⋯ →“这个房间中的智能体…”添加你的智能体。", menu: "共享房间控制", item: "这个房间中的智能体…", title: "这个房间中的智能体", host: "来自 Acme 的智能体", add: "添加我的智能体", leave: "离开" },
} as const;

for (const locale of ["en", "zh-CN"] as const) for (const width of [1280, 390]) {
  test(`mirror compact notice and room-header controls (${locale}, ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await signInAsOwner(page.request);
    const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
    const room = list.conversations.find((c) => c.kind === "room");
    test.skip(!room, "this server has no room");
    if (locale === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.route("**/api/conversations", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { conversations: { id: string }[] };
      const mirror = {
        hostOrg: "Acme", state: "active", agents: [],
        roster: [{ org: "Acme", kind: "person", name: "Pat" }, { org: "Acme", kind: "agent", name: "Scout" }],
        hostActivity: [{ agentId: "h1", name: "Scout", state: "working", tool: "bash" }],
      };
      await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => (c.id === room!.id ? { ...c, mirror } : c)) } });
    });
    await page.route(`**/api/conversations/${room!.id}/messages**`, (r) => r.request().method() === "GET" ? r.fulfill({ json: { messages: [] } }) : r.fallback());
    await page.goto(`/c/${room!.id}`);
    const w = WORDS[locale];
    await expect(page.getByTestId("mirror-line")).toContainText(w.line);
    await expect(page.getByTestId("mirror-line")).toContainText(w.hint);
    // The bar is only the notice and the composer: no standing button row.
    for (const id of ["mirror-add", "mirror-leave", "mirror-controls", "mirror-added"]) await expect(page.getByTestId(id)).toHaveCount(0);
    const menu = page.getByTestId("mirror-menu");
    await expect(menu).toHaveAccessibleName(w.menu);
    if (width === 390) expect((await menu.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await menu.click();
    const item = page.getByTestId("mirror-menu-agents");
    await expect(item).toHaveText(w.item);
    await item.click();
    const controls = page.getByTestId("mirror-controls");
    await expect(controls).toBeVisible();
    await expect(controls).toContainText(w.title);
    await expect(page.getByTestId("mirror-host-title")).toHaveText(w.host);
    await expect(page.getByTestId("mirror-host-activity")).toContainText("Scout");
    await expect(page.getByTestId("mirror-add")).toHaveText(w.add);
    await expect(page.getByTestId("mirror-leave")).toHaveText(w.leave);
    if (width === 390) for (const id of ["mirror-add", "mirror-leave"]) expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const panel = (await page.getByTestId("mirror-menu-panel").boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(0); expect(panel.x + panel.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.getByTestId("mirror-less").click();
    await expect(page.getByTestId("mirror-controls")).toHaveCount(0);
    await expect(page.getByTestId("mirror-add")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath(`p518-mirror-${locale}-${width}.png`) });
  });
}
