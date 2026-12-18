import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D120 on the page, at 1280 and 390, a server of its own: the owner talks to echo (the scripted provider, which reports its
// tokens), then Settings → Usage shows the owner's row with one turn, the echo row, the other split on a tap, the three ranges,
// and "included" (not an API-key provider). On a phone the tables are cards: nothing cut off, no sideways scroll, 44 px targets.
// A member never gets the route.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d120-${w}`);
  test.describe(`usage view at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`Settings → Usage at ${w}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      expect((await request.post("/api/conversations/dm-echo/messages", { data: { text: "count me", clientMessageId: `u-${w}` }, headers: { [CSRF]: csrf } })).status()).toBeLessThan(300);
      await expect.poll(async () => ((await (await request.get("/api/conversations/dm-echo/messages")).json()) as { messages: { senderRole: string }[] }).messages.some((m) => m.senderRole === "agent"), { timeout: 15_000 }).toBe(true);
      const api = (await (await request.get("/api/usage?range=today")).json()) as { people: { turns: number }[] };
      expect(api.people[0]?.turns).toBe(1);
      expect(JSON.stringify(api)).not.toContain("count me");

      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${srv.base()}/settings/usage`);
      const sec = page.getByTestId("usage-section");
      await expect(sec.getByRole("heading", { name: "Usage" })).toBeVisible();
      await expect(sec.getByTestId("usage-range-today")).toHaveAttribute("aria-checked", "true");
      await expect(sec.getByTestId("usage-since")).toContainText("Counted per person since ");
      const person = sec.getByTestId("usage-people-row");
      await expect(person).toHaveCount(1);
      await expect(person).toContainText("Owner");
      await expect(person.locator("td").nth(0)).toHaveText("1");
      await expect(person).toContainText("included");
      await expect(sec.getByTestId("usage-agents-row")).toContainText("echo");
      await sec.getByTestId("usage-people-open").click();
      await expect(sec.getByTestId("usage-people-detail")).toContainText("echo");
      if (w === 390) {
        for (const id of ["usage-range-today", "usage-range-7d", "usage-range-30d", "usage-people-open", "usage-agents-open"]) expect((await sec.getByTestId(id).first().boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
        // A card shows every value inside the page.
        const card = (await person.boundingBox())!;
        expect(card.x).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width).toBeLessThanOrEqual(390);
      }
      if (w === 1280) {
        // Desktop sweep: By person and By agent are two tables; their Turns, Tokens and Cost columns line up.
        const lefts = (id: string) => sec.getByTestId(id).locator("thead th").evaluateAll((ths) => ths.map((t) => Math.round(t.getBoundingClientRect().left)));
        expect(await lefts("usage-agents")).toEqual(await lefts("usage-people"));
      }
      expect(await noOverflow(page)).toBe(0);
      await sec.screenshot({ path: test.info().outputPath(`usage-${w}.png`) });
      for (const r of ["7d", "30d"] as const) {
        await sec.getByTestId(`usage-range-${r}`).click();
        await expect(sec.getByTestId(`usage-range-${r}`)).toHaveAttribute("aria-checked", "true");
        await expect(sec.getByTestId("usage-people-row")).toHaveCount(1);
      }
      await expect(sec.getByTestId("usage-note")).toContainText("Subscriptions you signed in with show \"included\"");

      // A member gets the owner-route refusal.
      const member = await page.context().request.fetch(`${srv.base()}/api/usage?range=today`, { headers: { cookie: "" } });
      expect(member.status()).toBeGreaterThanOrEqual(400);
    });
  });
}

// The layouts the real turn above doesn't reach (commander on d43bb5eb): a member, a removed person, a guest, Agents and
// reminders, an API-key agent with a cost and an "est." row, from a mocked /api/usage. At 390 the name buttons in the card
// headers have no box behind them.
const L = (key: string, name: string, turns: number, extra: Record<string, unknown> = {}) => ({ key, name, turns, inputTokens: turns * 1200, outputTokens: turns * 300, estTurns: 0, ...extra });
const MOCK = {
  range: "today", since: "2026-12-01", pricesDate: "2026-12-14",
  people: [L("p_owner", "Owner", 12, { included: true }), L("p_mia", "Mia (member)", 7, { costUsd: 0.42 }), L("p_gone", "A removed person", 3, { costUsd: 0.05, estTurns: 3 }),
    L("guest:Beta", "Guests from Beta", 2, { included: true }), L("system", "Agents and reminders", 5, { included: true, costUsd: 0.003 })],
  agents: [L("ada", "ada", 17, { included: true }), L("router", "router", 12, { costUsd: 0.473, estTurns: 3 })],
  pairs: [{ person: "p_owner", agent: "ada", turns: 12, inputTokens: 14400, outputTokens: 3600, estTurns: 0, included: true },
    { person: "p_mia", agent: "router", turns: 7, inputTokens: 8400, outputTokens: 2100, estTurns: 0, costUsd: 0.42 },
    { person: "p_gone", agent: "router", turns: 3, inputTokens: 3600, outputTokens: 900, estTurns: 3, costUsd: 0.05 },
    { person: "guest:Beta", agent: "ada", turns: 2, inputTokens: 2400, outputTokens: 600, estTurns: 0, included: true },
    { person: "system", agent: "ada", turns: 3, inputTokens: 3600, outputTokens: 900, estTurns: 0, included: true },
    { person: "system", agent: "router", turns: 2, inputTokens: 2400, outputTokens: 600, estTurns: 0, costUsd: 0.003 }],
};
for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d120m-${w}`);
  test.describe(`usage layouts at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`member, removed person, guest, system and est. rows at ${w}`, async ({ page }) => {
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.route("**/api/usage?*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK) }));
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${srv.base()}/settings/usage`);
      const sec = page.getByTestId("usage-section");
      const people = sec.getByTestId("usage-people-row");
      await expect(people).toHaveCount(5);
      await expect(people.nth(1)).toContainText("Mia (member)");
      await expect(people.nth(1)).toContainText("$0.42");
      await expect(people.nth(2)).toContainText("A removed person");
      await expect(people.nth(2)).toContainText("(est.)");
      await expect(people.nth(3)).toContainText("Guests from Beta");
      await expect(people.nth(4)).toContainText("Agents and reminders");
      await expect(people.nth(4)).toContainText("under $0.01 + included");
      await expect(sec.getByTestId("usage-agents-row").nth(1)).toContainText("$0.47 (est.)");
      await sec.getByTestId("usage-people-open").nth(4).click();
      await expect(sec.getByTestId("usage-people-detail")).toHaveCount(2);
      // After a tap (which leaves :hover on a phone) and a hover, still no box.
      for (const id of ["usage-people-open", "usage-agents-open"]) {
        await sec.getByTestId(id).first().hover();
        const bg = await sec.getByTestId(id).first().evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).borderTopWidth, getComputedStyle(el).boxShadow]);
        expect(bg, id).toEqual(["rgba(0, 0, 0, 0)", "0px", "none"]);
        expect(await sec.getByTestId("usage-people-open").nth(4).evaluate((el) => getComputedStyle(el).backgroundColor), "tapped").toBe("rgba(0, 0, 0, 0)");
      }
      if (w === 390) for (const r of await people.all()) { const b = (await r.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(390); }
      expect(await noOverflow(page)).toBe(0);
      await page.mouse.move(0, 0);
      await sec.screenshot({ path: test.info().outputPath(`usage-layouts-${w}.png`) });
    });
  });
}
