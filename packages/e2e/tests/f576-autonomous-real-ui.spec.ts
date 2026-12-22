import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { CSRF, PORT, raw, serviceToken, signInAsOwner } from "./helpers";

// #576 autonomous mode end to end against the real server (f576-autonomous-ui stubs the self-edit routes; this one does not).
// At 1280 and 390: the owner turns autonomous on from the agent menu through its confirm dialog (Escape and Cancel change
// nothing, focus goes back to the menu button), the agent's self_update in the owner's DM is then applied and shows in the
// profile history by the agent, one from a member's room message is held, and the owner approves one held edit, rejects the
// other and reverts a version, all from the History tab. Each width hires its own fake agent, so echo is never changed.
// [automapal-orcie-fe-3]

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const selfUpdate = (value: string) => ({ text: "done", tools: [{ name: "self_update", args: { field: "instructions", value } }] });
type Agent = { id: string; name: string; dmId: string };

async function member(playwright: { request: { newContext: (o: { baseURL: string }) => Promise<APIRequestContext> } }) {
  const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
  expect((await ctx.post("/api/test/login", { data: { as: "person", email: `auto-${letters()}@example.com` }, headers: { authorization: `Bearer ${serviceToken()}` } })).status()).toBe(200);
  const me = (await (await ctx.get("/api/session")).json()) as { personId: string; csrfToken: string };
  return { ctx, id: me.personId, csrf: me.csrfToken };
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.describe("#576 autonomous mode, real server", () => {
  // Two hires; moving the test clock past the hourly hire window before and after keeps this spec and the ones around it under the cap.
  const nextHour = async () => expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60_000 })).status).toBe(200);
  test.beforeAll(nextHour);
  test.afterAll(nextHour);

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`turn on with the confirm, held proposals and history at ${width}`, async ({ page, playwright }, info) => {
      const { csrfToken: csrf } = await signInAsOwner(page.request);
      const owner = page.request;
      await page.setViewportSize({ width, height });
      const hired = await owner.post("/api/agents", { data: { name: `Auto${letters()}`, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(hired.status(), await hired.text()).toBe(201);
      const a = (await hired.json()) as Agent;
      const level = async () => ((await (await owner.get("/api/agents")).json()) as { agents: { id: string; autonomy?: string }[] }).agents.find((x) => x.id === a.id)?.autonomy ?? "off";
      const history = async () => ((await (await owner.get(`/api/agents/${a.id}/profile/history`)).json()) as { versions: { v: number; by: string; to: string | null }[] }).versions;
      const held = async () => ((await (await owner.get(`/api/agents/${a.id}/proposals?state=held`)).json()) as { proposals: { id: string; to: string | null }[] }).proposals;
      const say = async (r: APIRequestContext, conv: string, text: string, token: string) =>
        expect((await r.post(`/api/conversations/${conv}/messages`, { data: { text, clientMessageId: `au-${letters()}` }, headers: { [CSRF]: token } })).status()).toBe(201);
      const replied = async (conv: string) => ((await (await owner.get(`/api/conversations/${conv}/messages`)).json()) as { messages: { senderId: string }[] }).messages.filter((m) => m.senderId === a.id).length;

      // Before autonomous, the agent's own edit is refused and nothing is recorded.
      expect((await control("POST", "/api/test/script", { agentId: a.id, replies: [selfUpdate("Refused while off.")] })).status).toBe(200);
      await say(owner, a.dmId, "change yourself", csrf);
      await expect.poll(() => replied(a.dmId), { timeout: 15_000 }).toBe(1);
      expect(await history()).toHaveLength(0);

      // The menu's Autonomous item asks first: Escape and Cancel leave it off, and focus goes back to the menu button.
      await page.goto(`/c/${a.dmId}`);
      const menuButton = page.getByTestId("agent-menu");
      await expect(menuButton).toBeVisible();
      await menuButton.click();
      await expect(page.getByTestId("autonomy-off")).toHaveAttribute("aria-checked", "true");
      await page.getByTestId("autonomy-autonomous").click();
      const dialog = page.getByTestId("autonomy-dialog").getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAccessibleName(`Turn on autonomous mode for ${a.name}?`);
      await expect(dialog).toContainText("wait for your approval");
      await expect(page.getByTestId("autonomy-cancel")).toBeFocused();
      await noSideScroll(page);
      await page.screenshot({ path: info.outputPath(`f576-real-${width}-confirm.png`), fullPage: true });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("autonomy-dialog")).toHaveCount(0);
      await expect(menuButton).toBeFocused();
      await menuButton.click();
      await page.getByTestId("autonomy-autonomous").click();
      await page.getByTestId("autonomy-cancel").click();
      await expect(page.getByTestId("autonomy-dialog")).toHaveCount(0);
      await expect(menuButton).toBeFocused();
      expect(await level()).toBe("off");

      // Confirm: set on the server, the note says so, and the menu shows it checked.
      await menuButton.click();
      await page.getByTestId("autonomy-autonomous").click();
      await page.getByTestId("autonomy-confirm").click();
      await expect(page.getByTestId("autonomy-dialog")).toHaveCount(0);
      await expect.poll(level).toBe("autonomous");
      await expect(page.getByText(`${a.name} is set to Autonomous.`)).toBeVisible();
      await menuButton.click();
      await expect(page.getByTestId("autonomy-autonomous")).toHaveAttribute("aria-checked", "true");
      await page.keyboard.press("Escape");

      // Now the owner's DM edit is applied (by the agent); a member's room message makes the next two held.
      expect((await control("POST", "/api/test/script", { agentId: a.id, replies: [selfUpdate("Write plainly.")] })).status).toBe(200);
      await say(owner, a.dmId, "write plainly", csrf);
      await expect.poll(async () => (await history()).length, { timeout: 15_000 }).toBe(1);
      expect((await history())[0]).toMatchObject({ by: "agent", to: "Write plainly." });
      const room = ((await (await owner.post("/api/rooms", { data: { title: `Auto room ${letters()}`, agentIds: [a.id] }, headers: { [CSRF]: csrf } })).json()) as { id: string }).id;
      const mia = await member(playwright);
      expect((await owner.patch(`/api/people/${mia.id}`, { data: { state: "approved" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      expect((await owner.put(`/api/people/${mia.id}/access`, { data: { role: "member", canSend: true, rooms: [room], agents: [a.id] }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      expect((await control("POST", "/api/test/script", { agentId: a.id, replies: [selfUpdate("Be terse."), selfUpdate("Shout.")] })).status).toBe(200);
      await say(mia.ctx, room, "please be terse", mia.csrf);
      await expect.poll(async () => (await held()).length, { timeout: 15_000 }).toBe(1);
      await say(mia.ctx, room, "please shout", mia.csrf);
      await expect.poll(async () => (await held()).length, { timeout: 15_000 }).toBe(2);
      await mia.ctx.dispose();
      expect(await history()).toHaveLength(1); // held, not applied
      const byText = async (t: string) => (await held()).find((p) => p.to === t)!.id;
      const terse = await byText("Be terse."), shout = await byText("Shout.");

      // History tab: the applied version and both held edits; approve one, reject the other, revert the approved one.
      await page.goto(`/c/${a.dmId}`);
      await page.getByTestId("edit-profile").click();
      await page.getByTestId("profile-tab-history").click();
      await expect(page.getByTestId("profile-history")).toBeVisible();
      await expect(page.getByTestId("profile-version")).toHaveCount(1);
      await expect(page.getByTestId("profile-version").first()).toContainText("by the agent");
      await expect(page.getByTestId("held-proposal")).toHaveCount(2);
      await expect(page.locator(`[data-testid="held-proposal"][data-id="${terse}"] [data-testid="held-proposal-reason"]`)).toBeVisible();
      await page.locator(`[data-testid="held-proposal"][data-id="${terse}"] summary`).click();
      await expect(page.locator(`[data-testid="held-proposal"][data-id="${terse}"] [data-testid="held-proposal-to"]`)).toHaveText("Be terse.");
      await expect(page.locator(`[data-testid="held-proposal"][data-id="${terse}"] [data-testid="held-proposal-from"]`)).toHaveText("Write plainly.");
      await noSideScroll(page);
      await page.screenshot({ path: info.outputPath(`f576-real-${width}-held.png`), fullPage: true });
      await page.locator(`[data-testid="held-proposal"][data-id="${terse}"] [data-testid="held-proposal-approve"]`).click();
      await expect(page.getByTestId("held-proposal")).toHaveCount(1);
      await expect(page.getByTestId("profile-version")).toHaveCount(2);
      await expect(page.getByTestId("profile-history-note")).toBeVisible();
      expect((await history())[0]).toMatchObject({ by: "owner", to: "Be terse." });
      await page.locator(`[data-testid="held-proposal"][data-id="${shout}"] [data-testid="held-proposal-reject"]`).click();
      await expect(page.getByTestId("held-proposals-empty")).toBeVisible();
      expect(await held()).toHaveLength(0);
      expect(((await (await owner.get(`/api/agents/${a.id}/proposals?state=rejected`)).json()) as { proposals: { id: string }[] }).proposals.map((p) => p.id)).toEqual([shout]);
      const approvedV = (await history())[0]!.v;
      await page.locator(`[data-testid="profile-version"][data-v="${approvedV}"] summary`).click();
      await page.locator(`[data-testid="profile-version"][data-v="${approvedV}"] [data-testid="profile-revert"]`).click();
      await expect(page.getByTestId("profile-version")).toHaveCount(3);
      expect((await history())[0]).toMatchObject({ by: "owner", to: "Write plainly." });
      await noSideScroll(page);
      await page.screenshot({ path: info.outputPath(`f576-real-${width}-history.png`), fullPage: true });

      // Leave the agent off again.
      expect((await owner.put(`/api/agents/${a.id}/autonomy`, { data: { level: "off" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    });
  }
});
