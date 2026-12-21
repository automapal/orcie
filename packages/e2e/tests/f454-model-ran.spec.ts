import { expect, test, type Page } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #454 on stubs: /api/usage answers with a ranModel that is not the agent's set model (a seeded claude/sonnet agent). Usage and
// the Agents overview show "Ran <model>" and the flag, in en and zh-CN, at 1280 and 390, light and dark, with nothing cut off.
// The server side (be-3) is stubbed from the contract. ORCIE_SHOTS=<dir> also writes the screenshots there. Author: automapal-orcie-frontend.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const WORDS = { en: { ran: "Ran ", flag: "not the set model" }, "zh-CN": { ran: "实际运行 ", flag: "与设置的模型不同" } } as const;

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
        const line = { key: agent.id, name: "Ran agent", turns: 1, inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 5, legacyTokens: 10, pricedTokens: 10, estTurns: 0, included: true, ranModel: "opus", ranProviderId: "claude", ranDiffers: true };
        await page.route("**/api/usage?*", (r) => r.fulfill({ json: { ...real, since: "2026-12-14", pricesDate: "2026-12-14", people: [], pairs: [], agents: [line] } }));
        await page.addInitScript((l) => { window.localStorage.setItem("orcie.locale", l); }, locale);
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
        const words = WORDS[locale];
        const shot = async (el: ReturnType<Page["getByTestId"]>, name: string) => { if (process.env.ORCIE_SHOTS) await el.screenshot({ path: `${process.env.ORCIE_SHOTS}/${name}-${locale}-${scheme}-${w}.png` }); };

        await page.goto("/agents");
        const row = page.getByTestId(`overview-row-${agent.id}`);
        await expect(row.getByTestId(`overview-ran-${agent.id}`)).toContainText(`${words.ran}Opus`);
        await expect(row.getByTestId(`overview-ran-${agent.id}-differs`)).toContainText(words.flag);
        expect(await noOverflow(page)).toBe(0);
        await shot(row, "overview");

        await page.goto("/settings/usage");
        const sec = page.getByTestId("usage-section");
        await expect(sec.getByTestId("usage-agents-ran")).toContainText(`${words.ran}Opus`);
        await expect(sec.getByTestId("usage-agents-ran-differs")).toContainText(words.flag);
        expect(await noOverflow(page)).toBe(0);
        await shot(sec, "usage");
      });
    }
  }
}
