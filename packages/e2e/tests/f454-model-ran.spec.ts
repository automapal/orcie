import { expect, test, type Page } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #454 on stubs: /api/usage answers with a ranModel that is not the agent's set model (a seeded claude/sonnet agent), plus the
// per-model tokens and the 24h mismatch flag. Usage shows the tokens per model; the Agents overview flags the mismatch, in en and
// zh-CN, at 1280 and 390, light and dark, with nothing cut off.
// The server side (be-3) is stubbed from the contract. ORCIE_SHOTS=<dir> also writes the screenshots there. Author: automapal-orcie-frontend.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const WORDS = {
  en: { diff: "set to Sonnet 5.5: balanced, ran Opus 5.5: strongest, slowest", opus: "Opus 5.5: strongest, slowest", haiku: "Haiku 5.5: fastest, lightest", priced16: "16 priced tokens", priced4: "4 priced tokens" },
  "zh-CN": { diff: "设置为 Sonnet 5.5：均衡，实际运行 Opus 5.5：最强，最慢", opus: "Opus 5.5：最强，最慢", haiku: "Haiku 5.5：最快，最轻", priced16: "16 计价令牌", priced4: "4 计价令牌" },
} as const;

for (const locale of ["en", "zh-CN"] as const) {
  for (const w of [1280, 390]) {
    for (const scheme of ["light", "dark"] as const) {
      test(`ran model: ${locale} ${w} ${scheme}`, async ({ page }) => {
        await signInAsOwner(page.request);
        const seeded = await page.request.post("/api/test/seed-agent", { data: { name: `Ran ${locale}${w}${scheme}`, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
        expect(seeded.status()).toBe(201);
        const agent = (await seeded.json()) as { id: string };
        const set = ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string; model: string }[] }).agents.find((a) => a.id === agent.id)!.model;
        expect(set).toBe("sonnet"); // the flag is asserted every time: the set model is known and is not the one that ran
        const real = (await (await page.request.get("/api/usage?range=today")).json()) as Record<string, unknown>;
        const tokens = (n: number) => ({ inputTokens: n, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: n, legacyTokens: 2 * n, pricedTokens: 2 * n });
        const line = { key: agent.id, name: "Ran agent", turns: 2, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, included: true, ranModel: "opus", ranProviderId: "claude", ranDiffers: true, ranMismatch24h: true,
          models: [{ model: "opus", providerId: "claude", tokens: tokens(8) }, { model: "haiku", providerId: "claude", tokens: tokens(2) }] };
        await page.route("**/api/usage?*", (r) => r.fulfill({ json: { ...real, since: "2026-12-14", pricesDate: "2026-12-14", people: [], pairs: [], agents: [line] } }));
        await page.addInitScript((l) => { window.localStorage.setItem("orcie.locale", l); }, locale);
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
        const words = WORDS[locale];
        const shot = async (el: ReturnType<Page["getByTestId"]>, name: string) => { if (process.env.ORCIE_SHOTS) await el.screenshot({ path: `${process.env.ORCIE_SHOTS}/${name}-${locale}-${scheme}-${w}.png` }); };

        await page.goto("/agents");
        const row = page.getByTestId(`overview-row-${agent.id}`);
        await expect(row.getByTestId(`overview-ran-${agent.id}`)).toContainText(words.diff);
        await expect(row.getByTestId(`overview-ran-${agent.id}-differs`)).toContainText(words.diff);
        expect(await noOverflow(page)).toBe(0);
        await shot(row, "overview");

        await page.goto("/settings/usage");
        const sec = page.getByTestId("usage-section");
        await expect(sec.getByTestId("usage-agents-ran")).toContainText(words.diff);
        await expect(sec.getByTestId("usage-agents-ran-differs")).toContainText(words.diff);
        const models = sec.getByTestId("usage-agents-models");
        await expect(models.getByTestId("usage-agents-model")).toHaveCount(2);
        await expect(models).toContainText(words.opus);
        await expect(models).toContainText(words.priced16);
        await expect(models).toContainText(words.haiku);
        await expect(models).toContainText(words.priced4);
        expect(await noOverflow(page)).toBe(0);
        await shot(sec, "usage");
      });
    }
  }
}
