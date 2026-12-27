import { expect, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner, unreadRows } from "./helpers";

// Tool transcript layout [automapal-orcie-fe-3]: the live activity transcript (D150) grew with every call of a long turn and
// pushed the chat column past the window. 28 calls made the box 1412 px tall at 800 px: the page scrolled, the composer
// fell below the fold, and the sidebar ended mid-screen leaving white under it (owner's screenshot, 2026-12-19). The list
// is now bounded and scrolls inside the bar, with the agent's line, the count and Stop kept in view.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

/** The test script takes at most 5 calls a reply; a real turn runs dozens, so the rows are cloned to 30 of them.
 * The script queue is shared by every echo turn, so under load a turn left over from an earlier spec can take the scripted
 * reply and this turn comes back as a plain echo (5 calls never showed, 15.6 s, bb5e2dc4). The script and the message are
 * sent again after a reset, up to 3 times; the failure names the turns the fake saw [automapal-orcie-be-3]. */
async function longTurn(page: Page): Promise<void> {
  let seen = "";
  for (let attempt = 1; ; attempt++) {
    expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [
      { name: "recall", args: { query: "one" } }, { name: "web_search", args: { query: "two" } },
      { name: "recall", args: { query: "three" } }, { name: "read_room", args: { room: "general" } },
      { name: "web_search", args: { query: "still working" }, hold: true },
    ] }] })).status).toBe(200);
    const ask = `a long turn please ${letters()}`;
    await page.getByTestId("composer-input").fill(ask);
    await page.getByTestId("composer-send").click();
    try {
      await expect(page.getByTestId("activity-call")).toHaveCount(5, { timeout: 15_000 });
      break;
    } catch (e) {
      const turns = JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: { seq: number; agentId: string; prompt: string }[] };
      seen += `\nattempt ${attempt}, asked "${ask}": ${turns.turns.slice(-4).map((t) => `#${t.seq} ${t.agentId} "${t.prompt.slice(-40)}"`).join("; ")}`;
      if (attempt >= 3) throw new Error(`the scripted 5-call turn never showed${seen}\n${String(e)}`);
      expect((await control("POST", "/api/test/reset")).status).toBe(200);
    }
  }
  await growCalls(page);
}

/** Clones the first call until the list has 30; run again if a re-render of the row dropped the clones. */
async function growCalls(page: Page): Promise<void> {
  await page.evaluate(() => {
    const list = document.querySelector('[data-testid="activity-row"] .activity-calls');
    if (!list || !list.firstElementChild) throw new Error("no activity calls to grow");
    while (list.children.length < 30) list.appendChild(list.firstElementChild.cloneNode(true));
  });
}

test.describe.configure({ mode: "serial" });
test.beforeEach(async () => { expect((await control("POST", "/api/test/reset")).status).toBe(200); });
test.afterEach(async () => { await control("POST", "/api/test/release"); });

/** A full run leaves well over a hundred rooms behind from earlier specs; the sidebar must scroll them inside itself. */
const LONG_LIST = 160;
async function manyRooms(page: Page): Promise<void> {
  const session = await signInAsOwner(page.request);
  const have = ((await (await page.request.get("/api/conversations")).json()) as { conversations: unknown[] }).conversations.length;
  for (let i = have; i < LONG_LIST; i++) {
    const r = await page.request.post("/api/rooms", { data: { title: `layout room ${i}`, agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
    expect(r.status()).toBeLessThan(300);
  }
}


for (const vp of [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }]) {
  test(`${vp.name} ${vp.width}px: a long call list scrolls inside the live transcript and does not push the page`, async ({ page }) => {
    test.setTimeout(120_000); // room for longTurn's 3 tries of 15 s plus the 15 s layout wait
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await manyRooms(page);
    await page.goto(`/c/${ECHO_DM}`);
    await expect(page.getByTestId("message-list")).toBeVisible();
    await unreadRows(page, LONG_LIST);
    await longTurn(page);
    // One read right after the clones raced the turn under load (3 full runs red, green alone): the reply's own re-renders
    // were still landing. The layout is read until it holds, for up to 15 s; a page that really scrolls still fails, and the
    // message names what sticks out below the window [automapal-orcie-be-2].
    await expect(async () => {
      await growCalls(page);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const row = document.querySelector<HTMLElement>('[data-testid="activity-row"]')!;
        const list = row.querySelector<HTMLElement>(".activity-calls")!;
        const mbox = document.querySelector<HTMLElement>(".mbox")!.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        const side = document.querySelector<HTMLElement>(".sidebar")!.getBoundingClientRect();
        return {
          pageScrollY: de.scrollHeight - window.innerHeight,
          pageScrollX: de.scrollWidth - window.innerWidth,
          innerHeight: window.innerHeight,
          rowHeight: rowBox.height,
          rowBottom: rowBox.bottom,
          listScrolls: list.scrollHeight > list.clientHeight,
          listOverflowY: getComputedStyle(list).overflowY,
          composerTop: mbox.top,
          composerBottom: mbox.bottom,
          sidebarHeight: side.height,
          below: [...document.querySelectorAll<HTMLElement>("body *")].filter((e) => e.getBoundingClientRect().bottom > window.innerHeight + 1
            && getComputedStyle(e).position !== "fixed").slice(-3).map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join(".")}[${e.dataset.testid ?? ""}]`).join(", "),
        };
      });
      expect(m.pageScrollY, `the page must not scroll vertically (below the window: ${m.below})`).toBeLessThanOrEqual(0);
      expect(m.pageScrollX, "no sideways scroll").toBeLessThanOrEqual(0);
      expect(m.rowHeight, "the transcript stays within half the window").toBeLessThanOrEqual(m.innerHeight * 0.55);
      expect(m.rowBottom, "the transcript ends above the composer").toBeLessThanOrEqual(m.composerTop + 20);
      expect(m.listScrolls, "the call list scrolls inside the transcript").toBe(true);
      expect(m.listOverflowY, "the call list is its own scroll box").toBe("auto");
      expect(m.composerTop, "the message box stays on screen").toBeGreaterThanOrEqual(0);
      expect(m.composerBottom, "the message box is not below the fold").toBeLessThanOrEqual(m.innerHeight + 1);
      if (vp.width >= 1280) expect(m.sidebarHeight, "the sidebar still fills the window").toBeGreaterThanOrEqual(m.innerHeight - 1);
    }).toPass({ timeout: 15_000 });
  });
}
