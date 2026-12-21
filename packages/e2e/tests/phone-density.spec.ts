import { expect, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// Phone density (owner, 2026-12-20): the chat screen kept its desktop padding on a phone. The header and the composer took
// two tool rows' worth of height, every provider-run call spent a line of its own on the "Input and output" link, and the
// working bar wrapped its name, state and count over three lines beside a Stop button. On a phone the spacing is tighter
// now, the call's link sits at the end of its row (still a 44 px tap target; the detail opens under the row), and the
// working bar is at most two lines beside its Stop.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const heightOf = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!.height;

test.describe.configure({ mode: "serial" });
test.beforeEach(async () => { expect((await control("POST", "/api/test/reset")).status).toBe(200); });
test.afterEach(async () => { await control("POST", "/api/test/release"); });

for (const vp of [{ name: "phone", width: 390, height: 844 }, { name: "large phone", width: 430, height: 932 }] as const) {
  test(`${vp.name} ${vp.width}px: the header, tool calls, working bar and composer stay compact`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const session = await signInAsOwner(page.request);
    const tag = letters();
    expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [
      { name: "Read", args: {}, end: "error", input: JSON.stringify({ file_path: `src/${tag}.ts` }), output: `ENOENT: no such file ${tag}\n    at fs`, errorSummary: `ENOENT: no such file ${tag}` },
      { name: "Bash", args: {}, end: "error", input: JSON.stringify({ command: `make check ${tag}`, description: `Run the ${tag} check` }), output: `error line ${tag}\n[exit code: 2]`, exitCode: 2 },
    ] }] })).status).toBe(200);
    await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `run the check ${tag}`, clientMessageId: `pd-${tag}` }, headers: { [CSRF]: session.csrfToken } });
    await expect.poll(async () => ((await (await page.request.get("/api/activity?agentId=echo&limit=20")).json()) as { entries: { tool: string; endedAt?: string }[] }).entries.filter((x) => x.endedAt).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await page.goto(`/c/${ECHO_DM}`);
    const reply = page.getByTestId("message").filter({ has: page.getByTestId("tool-calls") }).last();
    await reply.getByTestId("tool-calls").locator("summary").click();
    await expect(reply.getByTestId("tool-call")).toHaveCount(2);
    // Wait for the rows' final content (summary, state and time) before measuring, so the height is the settled one.
    await expect(reply.getByTestId("tool-call").first()).toContainText("ENOENT");
    await expect(reply.getByTestId("tool-call").first().locator(".post-call-took")).toBeVisible();
    await expect(reply.getByTestId("call-detail-toggle")).toHaveCount(2);
    // The header, the call rows with their links, and the composer take the height they need on a phone.
    expect(await heightOf(page, ".chat-header"), "header height").toBeLessThanOrEqual(58);
    expect((await reply.getByTestId("tool-calls").boundingBox())!.height, "two call rows with links").toBeLessThanOrEqual(150);
    const call = (await reply.getByTestId("tool-call").first().boundingBox())!;
    expect(call.height, "one call row").toBeLessThanOrEqual(52);
    expect(await heightOf(page, ".mbox"), "composer height").toBeLessThanOrEqual(94);
    // The link sits at the end of its row with a gap after the summary/state text, and is still a 44 px tap target inside it.
    const toggle = reply.getByTestId("call-detail-toggle").first();
    const t = (await toggle.boundingBox())!;
    expect(t.height, "44 px tap target").toBeGreaterThanOrEqual(44);
    expect(t.y, "link aligned with its row").toBeGreaterThanOrEqual(call.y - 1);
    expect(t.y + t.height, "link inside its row").toBeLessThanOrEqual(call.y + call.height + 1);
    expect(t.x, "link at the end of the row").toBeGreaterThan(call.x + call.width * 0.6);
    const gapBeforeLink = await reply.getByTestId("tool-call").first().evaluate((li) => {
      const link = li.querySelector(".call-toggle")!.getBoundingClientRect();
      const right = Math.max(...[...li.querySelectorAll(".post-call-summary, .post-call-what, .post-call-took")].map((e) => e.getBoundingClientRect().right));
      return link.left - right;
    });
    expect(gapBeforeLink, "gap before the link").toBeGreaterThanOrEqual(6);
    // It opens the detail under the row, with no sideways scroll.
    await toggle.click();
    await expect(reply.getByTestId("call-detail")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "no sideways scroll").toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`phone-density-${vp.width}-calls.png`) });
    await toggle.click();
    await expect(reply.getByTestId("call-detail")).toHaveCount(0);
    // A held turn: the working bar is at most two lines beside its Stop, the clock is not repeated, and the composer stays on screen.
    expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: "web_search", args: { query: "x" }, hold: true }] }] })).status).toBe(200);
    await page.getByTestId("composer-input").fill(`work please ${letters()}`);
    await page.getByTestId("composer-send").click();
    const live = page.getByTestId("activity-row");
    await expect(live).toBeVisible({ timeout: 5000 });
    await expect(live.getByTestId("activity-stop")).toBeVisible();
    expect(await heightOf(page, ".activity"), "working bar with its call list").toBeLessThanOrEqual(105);
    expect(await heightOf(page, ".activity-agent summary"), "working bar summary").toBeLessThanOrEqual(64);
    await expect(page.getByTestId("activity-elapsed"), "the call row already shows the clock").toBeHidden();
    const mbox = (await page.locator(".mbox").boundingBox())!;
    expect(mbox.y + mbox.height, "composer on screen").toBeLessThanOrEqual(vp.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "no sideways scroll while working").toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`phone-density-${vp.width}-working.png`) });
  });
}
