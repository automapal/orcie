import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Board #232 MessageText + Root a11y pass [automapal-orcie-fe-4], en + zh-CN at 1280 and 390. A code block's Copy result is said
// through an always-mounted status and focus stays on Copy; a code block or table that scrolls sideways is a named, focusable
// region (keyboard users can scroll it); Escape inside a post moves nothing. The too-busy and crash pages keep their <main>
// landmark with the alert on the words only (Reload outside it), and the heading takes focus. Set ORCIE_AXE_JS to an
// axe.min.js to run the axe scan too (the repo has no axe).

const LANGS = [
  ["en", { copied: /^(Copied|Copy failed)$/, code: "Code, scrolls sideways", table: "Table, scrolls sideways", busy: "Too many requests" }],
  ["zh-CN", { copied: /^(已复制|复制失败)$/, code: "代码，可横向滚动", table: "表格，可横向滚动", busy: "请求过多" }],
] as const;
const SIZES = [[1280, 800], [390, 844]] as const;
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
// The web app's hueOf (apps/web/src/Avatar.tsx): the agent is named so its author name is name-hue-3, the green that was
// under 4.5:1 on white before #1114, so the pane scan below covers a name colour. [automapal-orcie-fe-4]
const hueOf = (name: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
  h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b); h ^= h >>> 16;
  return (h >>> 0) % 12;
};
const nameWithHue = (hue: number) => { for (;;) { const n = `Mt${letters()}`; if (hueOf(n) === hue) return n; } };
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el && el !== document.body ? (el.getAttribute("data-testid") ?? el.tagName.toLowerCase()) : "body";
});
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function axe(page: Page, include: string): Promise<string[]> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path) return [];
  await page.route("**/__axe232t.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  await page.addScriptTag({ url: "/__axe232t.js" });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: unknown[] }> }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
  }, include);
}

const WIDE = "x".repeat(240);
const TEXT = ["Short code:", "```", "ls", "```", "Wide code:", "```", `echo ${WIDE}`, "```", "| a | b | c | d | e | f | g | h |", "|---|---|---|---|---|---|---|---|",
  `| ${WIDE.slice(0, 60)} | ${WIDE.slice(0, 60)} | ${WIDE.slice(0, 60)} | ${WIDE.slice(0, 60)} | 5 | 6 | 7 | 8 |`].join("\n");

for (const [lang, words] of LANGS) for (const [w, h] of SIZES) {
  test(`message code blocks and tables by keyboard (${lang}, ${w})`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
    const session = await signInAsOwner(page.request);
    const name = nameWithHue(3);
    const made = await page.request.post("/api/agents", { headers: { [CSRF]: session.csrfToken }, data: { name, providerId: "fake" } });
    expect(made.status()).toBe(201);
    const agent = (await made.json()) as { id: string; dmId: string };
    const sent = await page.request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: TEXT, clientMessageId: `mt-${name}` }, headers: { [CSRF]: session.csrfToken } });
    expect(sent.ok()).toBe(true);
    await setLang(page, lang);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/c/${agent.dmId}`);

    const blocks = page.getByTestId("code-block");
    await expect(blocks).toHaveCount(2);
    // The short block doesn't scroll, so it is no tab stop; the wide one is a named region that takes focus.
    await expect(blocks.nth(0).locator("pre")).not.toHaveAttribute("tabindex");
    const widePre = blocks.nth(1).locator("pre");
    await expect(widePre).toHaveAttribute("tabindex", "0");
    await expect(widePre).toHaveAttribute("role", "region");
    await expect(widePre).toHaveAttribute("aria-label", words.code);
    const table = page.getByTestId("post-table");
    await expect(table).toHaveAttribute("tabindex", "0");
    await expect(table).toHaveAttribute("aria-label", words.table);

    await widePre.focus();
    // Hold a moment: the list re-renders as the fake agent answers, and that must not remount the block and drop focus.
    await page.waitForTimeout(1500);
    expect(await focused(page)).toBe("pre");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("End");
    await expect.poll(() => widePre.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    expect(await focused(page)).toBe("pre");

    const copy = blocks.nth(1).getByTestId("code-copy");
    await copy.focus();
    await page.keyboard.press("Enter");
    await expect(blocks.nth(1).getByTestId("code-copy-live")).toHaveText(words.copied);
    expect(await focused(page)).toBe("code-copy");
    await expect(copy.locator("[aria-hidden=true]")).toHaveText(words.copied);
    await expect(blocks.nth(1).getByTestId("code-copy-live")).toHaveText("", { timeout: 5_000 });
    // Copy sits above the code on a phone, so the code's first line isn't under it.
    const c = (await copy.boundingBox())!, p = (await widePre.boundingBox())!;
    if (w < 600) expect(c.y + c.height).toBeLessThanOrEqual(p.y + 1);
    expect(c.height).toBeGreaterThanOrEqual(w < 600 ? 44 : 20);

    // The whole message pane: the list, each post's author, time and tools, and the jump button (#232). [automapal-orcie-fe-4]
    await expect(page.locator(".post-author.name-hue-3", { hasText: name }).first()).toBeVisible({ timeout: 20_000 });
    expect(await axe(page, ".pane")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`msg-${lang}-${w}.png`) });
  });

  test(`too-busy page keeps <main>, alert on the words, focus on the heading (${lang}, ${w})`, async ({ page }) => {
    await setLang(page, lang);
    await page.setViewportSize({ width: w, height: h });
    await page.route("**/api/session", (r) => r.fulfill({ status: 429, body: "" }));
    await page.goto("/");
    const pageEl = page.getByTestId("too-many-requests");
    await expect(pageEl).toHaveJSProperty("tagName", "MAIN");
    await expect(pageEl).not.toHaveAttribute("role");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(words.busy);
    await expect(alert.getByRole("button")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("H1");
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("reload-page");
    await page.keyboard.press("Escape");
    expect(await focused(page)).toBe("reload-page");
    expect(await axe(page, "body")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`busy-${lang}-${w}.png`) });
  });
}
