import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #229 card polish: the Connected service agents cards and form in Settings > Safety at 1280 and 390, in English and 简体中文.
// GET /api/agents gets two connected agents added (a long one-word name that is connected, and one whose login expired) so the
// layout is checked without a live service; the connect flow itself is covered against the real server in p229-consent-ui.
// Author: automapal-orcie-fe-3.

const LONG = "Acme-Research-Assistant-Production-East1"; // 40 characters, the most the form allows, and no space to break at
const extra = [
  { id: "conn-long", name: LONG, connector: { service: "Example Agents Cloud Platform Service", status: "connected" } },
  { id: "conn-expired", name: "研究助手", connector: { service: "Example Agents", status: "login expired" } },
];

async function dress(page: Page) {
  await page.route((u) => u.pathname === "/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Record<string, unknown>[] };
    const base = body.agents.find((a) => a["id"] === "echo") ?? body.agents[0]!;
    body.agents = [...body.agents, ...extra.map((x) => ({ ...base, ...x, dmId: undefined }))];
    return route.fulfill({ response: res, json: body });
  });
}

/** Visible elements past the right edge, small tap targets, and text that runs out of its box, inside `root`. */
async function audit(page: Page, root: string) {
  return page.evaluate((sel) => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    const r = document.querySelector(sel);
    if (!r) return ["missing " + sel];
    for (const el of Array.from(r.querySelectorAll<HTMLElement>("*"))) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
      const id = `${el.tagName.toLowerCase()}${el.dataset["testid"] ? "[" + el.dataset["testid"] + "]" : ""}.${el.className}`.slice(0, 80);
      if (b.right > vw + 0.5) out.push(`overflow ${id} right=${Math.round(b.right)}`);
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "visible" && el.clientWidth > 0) out.push(`spills ${id}`);
      if (el.matches("button, input:not([type=hidden])") && b.height < 40) out.push(`small ${id} ${Math.round(b.width)}x${Math.round(b.height)}`);
    }
    if (document.documentElement.scrollWidth > vw) out.push(`page scrolls sideways ${document.documentElement.scrollWidth}`);
    return out;
  }, root);
}

for (const [locale, width, height] of [["en", 1280, 800], ["en", 390, 844], ["zh-CN", 1280, 800], ["zh-CN", 390, 844]] as const) {
  const zh = locale === "zh-CN";
  test(`connected agent cards at ${locale} ${width}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await dress(page);
    await page.goto("/settings/safety");
    const section = page.getByTestId("connected-agents-section");
    const cards = section.getByTestId("connector-card");
    await expect(cards).toHaveCount(2);
    const ok = cards.filter({ hasText: LONG });
    const expired = cards.filter({ hasText: "研究助手" });
    await ok.scrollIntoViewIfNeeded();

    // The list is a list of cards, not bullets, and each card says what it is in one name: name, service, status.
    expect(await section.getByTestId("connector-list").evaluate((e) => getComputedStyle(e).listStyleType)).toBe("none");
    await expect(ok.getByTestId("connector-status")).toHaveText(zh ? "已连接" : "connected");
    await expect(expired.getByTestId("connector-status")).toHaveText(zh ? "登录已过期" : "login expired");
    // "connected" reads as a good state and "login expired" as a warning, in colour as well as words.
    const colour = (l: typeof ok) => l.getByTestId("connector-status").evaluate((e) => getComputedStyle(e).color);
    const body = await page.locator("body").evaluate((e) => getComputedStyle(e).color);
    expect(await colour(ok)).not.toBe(body);
    expect(await colour(expired)).not.toBe(await colour(ok));
    // The status stays whole: it doesn't break across lines in either language.
    for (const c of [ok, expired]) {
      const chip = c.getByTestId("connector-status");
      expect(await chip.evaluate((e) => e.getClientRects().length), "status chip on one line").toBe(1);
    }
    // The sign-in under an expired card has its own label and a button big enough to tap.
    await expect(expired.getByLabel(zh ? "研究助手 的新凭据" : "New credential for 研究助手")).toBeVisible();

    expect(await audit(page, "[data-testid=connected-agents-section]")).toEqual([]);
    await section.screenshot({ path: info.outputPath(`cards-${locale}-${width}.png`) });
  });
}
