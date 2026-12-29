import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #1669 slice 4 [automapal-orcie-fe-2]: the To-dos section of Needs you at 1280 and 390 px, in en and zh-CN. The server's
// to-do routes land in be's slices 1 and 2, so GET /api/todos and the action POSTs are answered here in the contract's shapes (TodoListBody, TodoBody).
// Each size and language: every field shows, nothing scrolls sideways, the buttons and the note are big enough to tap on a
// phone, Done sends the note and the card leaves.

const SIZES = [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }] as const;
const LANGS = ["en", "zh-CN"] as const;
const card = (id: string, over: Record<string, unknown> = {}) => ({
  id, state: "open",
  source: { conversationId: "room-ops", roomTitle: "Operations and release coordination", agentId: "ada", agentName: "Ada the release helper", onBehalfOf: { id: "p_ann", name: "Ann Example" } }, recipientId: "owner",
  title: "Review and merge the deploy fix before the Friday release window closes",
  body: "The fix for the failing health check is ready. It changes the probe timeout from 5 s to 15 s and adds a retry.",
  action: "Review and merge the MR", links: [{ label: "MR 12", url: "https://git.example.com/group/project/-/merge_requests/12" }, { label: "", url: "https://ci.example.com/pipelines/123456789/a-very-long-path-without-breaks" }],
  due: "2026-12-30", createdAt: "2026-12-20T10:00:00Z", ...over,
});

async function stub(page: Page) {
  let open = [card("td_1"), card("td_2", { title: "Check the invoice total", body: undefined, action: undefined, links: undefined, due: undefined, tainted: true, source: { conversationId: "room-ops", roomTitle: "Ops", agentId: "ada", agentName: "Ada" } })];
  const posts: { url: string; body: unknown }[] = [];
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features as object), requests: true } } });
  });
  await page.route("**/api/requests**", (route) => route.fulfill({ json: { requests: [], openCount: 0 } }));
  await page.route("**/api/todos**", async (route) => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: { todos: open } });
    const id = /\/api\/todos\/([^/]+)\//.exec(req.url())?.[1];
    posts.push({ url: new URL(req.url()).pathname, body: req.postDataJSON() });
    const done = open.find((x) => x.id === id)!;
    open = open.filter((x) => x.id !== id);
    return route.fulfill({ json: { todo: { ...done, state: "done" } } });
  });
  return posts;
}

for (const lang of LANGS) {
  for (const size of SIZES) {
    test(`fe2-1669-ui: To-dos on Needs you, ${lang} at ${size.width} px`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.addInitScript((l) => { window.localStorage.setItem("orcie.locale", l); }, lang);
      const posts = await stub(page);
      await page.goto("/needs");
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      const section = page.getByTestId("todos-section");
      await expect(section).toBeVisible();
      await expect(page.getByTestId("todo-card")).toHaveCount(2);
      await expect(page.getByTestId("todos-count")).toHaveText("2");
      const first = page.getByTestId("todo-card").first();
      for (const id of ["todo-agent", "todo-room", "todo-behalf", "todo-due", "todo-title", "todo-body", "todo-action", "todo-no-access", "todo-note", "todo-done", "todo-rework", "todo-reject"]) {
        await expect(first.getByTestId(id), id).toBeVisible();
      }
      await expect(first.getByTestId("todo-link")).toHaveCount(2);
      await expect(page.getByTestId("todo-card").nth(1).getByTestId("todo-tainted")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
      // Nothing in a card reaches past the card's right edge (long titles and links wrap).
      const over = await first.evaluate((c) => {
        const r = c.getBoundingClientRect();
        return [...c.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > r.right + 1).map((e) => e.getAttribute("data-testid") ?? e.tagName);
      });
      expect(over, "past the card's edge").toEqual([]);
      if (size.width < 600) {
        for (const id of ["todo-done", "todo-rework", "todo-reject", "todo-room"]) {
          const b = await first.getByTestId(id).boundingBox();
          expect(b!.height, `${id} tap height`).toBeGreaterThanOrEqual(44);
        }
      }
      await page.screenshot({ path: info.outputPath(`todos-${lang}-${size.width}.png`), fullPage: true });
      await first.getByTestId("todo-note").fill("Merged, thanks");
      await first.getByTestId("todo-done").click();
      await expect(page.getByTestId("todo-card")).toHaveCount(1);
      await expect(page.getByTestId("todos-status")).not.toBeEmpty();
      expect(posts).toEqual([{ url: "/api/todos/td_1/complete", body: { note: "Merged, thanks" } }]);
    });
  }
}
