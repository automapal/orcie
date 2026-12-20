import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #463 reflow at 320 px: Settings → Usage with a real turn by a 40-character, unbroken agent name (the longest name the server
// takes). The reflow sweep only hired a long-named agent and never ran a turn, so Usage rendered empty and never showed a long
// name. Here the long name is in the by-agent row, in the by-person detail row (plain text, no button) and in the by-agent
// table opening to the person it counted to: both tables and an open detail row stay inside a 320 px screen.
// [automapal-orcie-fe-4]
const LONG = "Long_agent_name_with_underscores_1234567";
const W = 320;
// The document must not scroll sideways, and neither may any inner pane: `.admin` is `overflow-y: auto`, which makes it a
// horizontal scroll container too, so a too-wide row scrolls there without changing documentElement.scrollWidth.
const sideways = (p: Page) => p.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const bad: string[] = [];
  if (document.documentElement.scrollWidth > vw + 1) bad.push(`html scrollWidth=${document.documentElement.scrollWidth} vw=${vw}`);
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (r.width === 0 || r.height === 0 || s.visibility === "hidden" || s.position === "fixed") continue;
    const name = `${el.tagName.toLowerCase()}.${(typeof el.className === "string" ? el.className : "").trim().split(/\s+/).join(".")}`;
    if (el.scrollWidth > el.clientWidth + 1 && s.overflowX !== "visible" && s.overflowX !== "hidden") bad.push(`${name} scrolls sideways: scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}`);
    if (r.right > vw + 1 || r.left < -1) bad.push(`${name} outside viewport: left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`);
  }
  return Array.from(new Set(bad));
});
const noOverflow = async (p: Page, when: string) => { expect(await sideways(p), `${when}: sideways scroll / out of viewport`).toEqual([]); };
// Every visible row/card must sit inside the viewport, not just the document scroll width.
const insideViewport = async (page: Page, testIds: string[]) => {
  for (const id of testIds) for (const el of await page.getByTestId(id).all()) {
    const b = (await el.boundingBox())!;
    expect(b.x, `${id} left`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${id} right`).toBeLessThanOrEqual(W + 1);
  }
};

const srv = ownServer("fe-usage-long-320");
test.describe("Settings → Usage with a long agent name at 320 px", () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    await srv.setup();
  });
  test.afterAll(async () => { await srv.teardown(); });

  test(`long agent name in both tables and an open detail row at ${W} px`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const h = { [CSRF]: csrf };
    const made = await request.post("/api/agents", { data: { name: LONG, providerId: "fake" }, headers: h });
    expect(made.status(), await made.text()).toBe(201);
    const agent = (await made.json()) as { id: string; name: string; dmId: string };
    expect(agent.name).toBe(LONG);
    const sent = await request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: "count one turn for the long name", clientMessageId: `long-${Date.now()}` }, headers: h });
    expect(sent.status(), await sent.text()).toBeLessThan(300);
    await expect.poll(async () => ((await (await request.get(`/api/conversations/${agent.dmId}/messages`)).json()) as { messages: { senderRole: string }[] }).messages.some((m) => m.senderRole === "agent"), { timeout: 15_000 }).toBe(true);
    type Usage = { people: { name: string; turns: number }[]; agents: { name: string; turns: number }[]; pairs: { person: string; agent: string; turns: number }[] };
    await expect.poll(async () => {
      const u = (await (await request.get("/api/usage?range=today")).json()) as Usage;
      return u.agents.find((a) => a.name === LONG)?.turns ?? 0;
    }, { timeout: 15_000 }).toBeGreaterThan(0);
    const usage = (await (await request.get("/api/usage?range=today")).json()) as Usage;
    expect(usage.people.some((p) => p.turns > 0)).toBe(true);
    expect(usage.pairs.some((p) => p.agent === agent.id && p.turns > 0)).toBe(true);

    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: W, height: 800 });
    await page.goto(`${srv.base()}/settings/usage`);
    const sec = page.getByTestId("usage-section");
    await expect(sec.getByTestId("usage-people-row")).toHaveCount(1);
    await expect(sec.getByTestId("usage-people-row")).toContainText("Owner");
    const agentRow = sec.getByTestId("usage-agents-row");
    await expect(agentRow).toHaveCount(1);
    await expect(agentRow).toContainText(LONG);
    await noOverflow(page, "collapsed tables");

    // By-person split: the detail row shows the long agent name as plain text (the server's name, not a button).
    await sec.getByTestId("usage-people-open").first().click();
    const personDetail = sec.getByTestId("usage-people-detail");
    await expect(personDetail).toHaveCount(1);
    await expect(personDetail).toContainText(LONG);
    // #375: the open detail row also shows the four token buckets, and they fit inside the card too.
    const personBuckets = sec.getByTestId("usage-people-buckets");
    await expect(personBuckets).toHaveCount(1);
    await expect(personBuckets).toContainText("Uncached input");
    await noOverflow(page, "by-person detail open");
    await insideViewport(page, ["usage-people-row", "usage-people-detail", "usage-people-buckets", "usage-agents-row"]);
    await sec.screenshot({ path: test.info().outputPath("usage-long-name-320-person-open.png") });

    // By-agent split: the long name is the row button (it wraps); its detail row names the person.
    await sec.getByTestId("usage-agents-open").first().click();
    await expect(sec.getByTestId("usage-people-detail")).toHaveCount(0);
    const agentDetail = sec.getByTestId("usage-agents-detail");
    await expect(agentDetail).toHaveCount(1);
    await expect(agentDetail).toContainText("Owner");
    const agentBuckets = sec.getByTestId("usage-agents-buckets");
    await expect(agentBuckets).toHaveCount(1);
    await expect(agentBuckets).toContainText("Output");
    await noOverflow(page, "by-agent detail open");
    await insideViewport(page, ["usage-agents-row", "usage-agents-detail", "usage-agents-buckets", "usage-people-row"]);
    await sec.screenshot({ path: test.info().outputPath("usage-long-name-320-agent-open.png") });

    // The long row button still wraps inside its card instead of pushing the card out.
    const open = sec.getByTestId("usage-agents-open").first();
    const b = (await open.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(W + 1);
  });
});
