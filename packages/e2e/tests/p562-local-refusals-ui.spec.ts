import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #562 close-out: the Local model card shows each of the server's 4 probe refusals in words the owner can act on, and the OpenAI-only
// one links to the bridge guide (docs/local-models/openai-bridge.md on GitHub). The e2e server has no model server to probe, so the
// provider list, the endpoint list, add and check are answered here in the server's own shapes (server.ts, local-probe.ts).
// [automapal-orcie-fe-2]
const BRIDGE_DOC = "https://github.com/automapal/orcie/blob/main/docs/local-models/openai-bridge.md";
const REFUSALS = [
  { code: "local_bad_url", status: 400,
    en: "That address isn't valid. Use http:// or https:// and a host.", zh: "地址无效。请使用 http:// 或 https:// 加主机名。" },
  { code: "local_unreachable", status: 502,
    en: "Orcie couldn't reach that address. Check that the server is running and reachable from here.", zh: "Orcie 无法访问该地址。请确认服务器正在运行且可从这里访问。" },
  { code: "local_not_anthropic_api", status: 502,
    en: "The server answered, but it doesn't speak the Anthropic API.", zh: "服务器有响应，但不支持 Anthropic API。" },
  { code: "local_openai_only", status: 502,
    en: "This server only speaks the OpenAI API. Put a bridge such as LiteLLM in front of it and register the bridge.",
    zh: "该服务器只支持 OpenAI API。请在它前面放一个 LiteLLM 之类的桥接，然后登记桥接地址。" },
] as const;
const LINK = { en: "How to set up a bridge", "zh-CN": "如何设置桥接" } as const;
const endpoint = { id: "acct_lab", label: "Lab", baseUrl: "http://10.0.0.9:11434", hasKey: false, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "2026-12-20T10:00:00Z" };

async function stub(page: Page, refusal: () => { code: string; status: number }) {
  await page.route("**/api/providers", (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { providers: [{ id: "claude", signedIn: true }, { id: "local", signedIn: true }] } }) : route.fallback());
  await page.route("**/api/providers/local/accounts", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { accounts: [endpoint] } });
    const r = refusal();
    return route.fulfill({ status: r.status, json: { error: "refused", code: r.code } });
  });
  await page.route("**/api/providers/local/accounts/*/check", (route) => {
    const r = refusal();
    return route.fulfill({ status: r.status, json: { error: "refused", code: r.code } });
  });
}

for (const loc of ["en", "zh-CN"] as const) for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Local model card: the 4 probe refusals, and the bridge link on OpenAI-only (${loc} ${w})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    let current: (typeof REFUSALS)[number] = REFUSALS[0];
    await stub(page, () => current);
    await page.goto("/settings/providers");
    const card = page.getByTestId("local-card");
    await expect(card.getByTestId("local-endpoint-acct_lab")).toBeVisible();

    // Add: each refusal in words; only OpenAI-only carries the link.
    await card.getByTestId("local-add").click();
    await card.getByTestId("local-add-label").fill("Bridge test");
    await card.getByTestId("local-add-url").fill("http://10.0.0.20:8000");
    for (const r of REFUSALS) {
      current = r;
      await card.getByTestId("local-add-save").click();
      const err = card.getByTestId("local-add-error");
      await expect(err).toContainText(loc === "en" ? r.en : r.zh);
      const link = card.getByTestId("local-add-error-bridge");
      if (r.code === "local_openai_only") {
        await expect(link).toHaveText(LINK[loc]);
        await expect(link).toHaveAttribute("href", BRIDGE_DOC);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toHaveAttribute("rel", "noopener noreferrer");
      } else await expect(link).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await card.getByTestId("local-add-error").scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`p562-add-openai-only-${loc}-${w}.png`) });

    // #94: every variant checks the refusal words above; Check again on a row runs once, in en at 1280. [automapal-orcie-frontend]
    if (loc !== "en" || w !== 1280) return;
    // Check again on a listed endpoint: the same refusal and link on the row.
    current = REFUSALS[3];
    await card.getByTestId("local-check-acct_lab").click();
    await expect(card.getByTestId("local-error-acct_lab")).toContainText(loc === "en" ? REFUSALS[3].en : REFUSALS[3].zh);
    await expect(card.getByTestId("local-error-acct_lab-bridge")).toHaveAttribute("href", BRIDGE_DOC);
    current = REFUSALS[1];
    await card.getByTestId("local-check-acct_lab").click();
    await expect(card.getByTestId("local-error-acct_lab")).toContainText(loc === "en" ? REFUSALS[1].en : REFUSALS[1].zh);
    await expect(card.getByTestId("local-error-acct_lab-bridge")).toHaveCount(0);
  });
}
