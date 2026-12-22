import { expect, test, type Page } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// #454 on a real turn (no stubbed /api/usage): an agent set to sonnet answers on opus, the fake provider reports the model that
// ran, the server stores it, audits turn.model_mismatch once, and the owner sees the "set to X, ran Y" flag on the Agents overview
// and Settings > Usage, at 1280 and 390, with nothing cut off. An agent whose turn ran on its set model gets no flag.
// f454-model-ran.spec covers the same screens on stubs (en/zh-CN, light/dark). Author: automapal-orcie-fe-3.
const control = (route: string, body: unknown) => raw("POST", route, { authorization: `Bearer ${serviceToken()}` }, JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const width of [1280, 390]) {
  test(`a turn that ran on another model shows the flag (${width})`, async ({ page }) => {
    const session = await signInAsOwner(page.request);
    const tag = letters();
    const hire = async (name: string) => {
      const r = await page.request.post("/api/agents", { data: { name, providerId: "fake", model: "sonnet" }, headers: { [CSRF]: session.csrfToken } });
      expect(r.status()).toBe(201);
      return (await r.json()) as { id: string; dmId: string };
    };
    const off = await hire(`Off${tag}`);
    const same = await hire(`Same${tag}`);
    const say = async (a: { id: string; dmId: string }, reply: Record<string, unknown>) => {
      expect((await control("/api/test/script", { agentId: a.id, replies: [reply] })).status).toBe(200);
      const sent = await page.request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: `go ${tag}`, clientMessageId: `r454-${tag}-${a.id}` }, headers: { [CSRF]: session.csrfToken } });
      expect(sent.status()).toBe(201);
      await expect.poll(async () => ((await (await page.request.get(`/api/conversations/${a.dmId}/messages`)).json()) as { messages: { text: string }[] }).messages.some((m) => m.text === "done"), { timeout: 15_000 }).toBe(true);
    };
    await say(off, { text: "done", ran: "claude-opus-4-5", usage: { inputTokens: 30, outputTokens: 10 }, models: [{ model: "claude-opus-4-5", inputTokens: 24, outputTokens: 8 }, { model: "claude-haiku-4-5", inputTokens: 6, outputTokens: 2 }] });
    await say(same, { text: "done", ran: "sonnet", usage: { inputTokens: 10, outputTokens: 4 }, models: [{ model: "sonnet", inputTokens: 10, outputTokens: 4 }] });

    // The server side: one mismatch audited for the off agent, none for the other.
    const audit = ((await (await page.request.get("/api/audit?kind=turn.model_mismatch")).json()) as { entries: { detail: string }[] }).entries.map((e) => e.detail);
    expect(audit.some((d) => d.includes("claude-opus-4-5") && d.includes("sonnet"))).toBe(true);

    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.goto("/agents");
    const offRow = page.getByTestId(`overview-row-${off.id}`);
    await expect(offRow.getByTestId(`overview-ran-${off.id}-differs`)).toBeVisible();
    await expect(offRow.getByTestId(`overview-ran-${off.id}-differs`)).toContainText("Sonnet");
    await expect(offRow.getByTestId(`overview-ran-${off.id}-differs`)).toContainText("claude-opus-4-5");
    const sameRow = page.getByTestId(`overview-row-${same.id}`);
    await expect(sameRow).toBeVisible();
    await expect(sameRow.getByTestId(`overview-ran-${same.id}-differs`)).toHaveCount(0);
    expect(await noOverflow(page)).toBe(0);

    await page.goto("/settings/usage");
    const sec = page.getByTestId("usage-section");
    await expect(sec.getByTestId("usage-agents-ran-differs").first()).toBeVisible();
    const models = sec.getByTestId("usage-agents-models").first();
    await expect(models.getByTestId("usage-agents-model").first()).toBeVisible();
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`ran-${width}.png`) });
  });
}
