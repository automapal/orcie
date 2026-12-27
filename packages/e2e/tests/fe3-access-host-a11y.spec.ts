import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// AccessRequests + HostAgent a11y [automapal-orcie-fe-3], en + zh-CN at 1280 and 390. Approve… / Deny… move focus into what they
// open, Escape and Cancel put it back, an answered card hands focus to the next card and then to the Needs you panel, and Restart /
// Unlink hand focus to the host bar once their button goes. The routes are answered here (shaped like the server's), so no public
// address or Mac host is needed. Set ORCIE_AXE_JS to an axe.min.js to scan; without it the spec checks focus, names and layout.

const LANGS = ["en", "zh-CN"] as const;
const SIZES = [[1280, 800], [390, 844]] as const;
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return "body";
  const card = el.closest<HTMLElement>("[data-testid=access-card]");
  return `${card ? `${card.dataset.id}/` : ""}${el.getAttribute("data-testid") ?? el.tagName.toLowerCase()}`;
});
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function axe(page: Page, include: string): Promise<string[]> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path) return [];
  await page.route("**/__axefe3.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ url: "/__axefe3.js" });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: unknown[] }> }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
  }, include);
}

const when = (ms: number) => new Date(Date.now() + ms).toISOString();

for (const lang of LANGS) for (const [w, h] of SIZES) {
  test(`access requests ${lang} ${w}: focus moves in, Escape / Cancel put it back, answered cards hand it on`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await setLang(page, lang);
    await signInAsOwner(page.request);
    let left = [
      { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000) },
      { id: "p_bob", displayName: "Bob", email: "bob@example.test", requestedAt: when(-60_000), expiresAt: when(14 * 86_400_000) },
    ];
    await page.route("**/api/people/requests", (r) => r.fulfill({ json: { requests: left, full: false } }));
    await page.route(/\/api\/people\/[^/]+\/(approve|deny)$/, (r) => {
      const p = new URL(r.request().url()).pathname;
      left = left.filter((q) => !p.includes(q.id));
      return r.fulfill({ json: {} });
    });
    await page.goto("/needs");
    await expect(page.getByTestId("access-card")).toHaveCount(2);
    expect(await axe(page, "[data-testid=access-requests]")).toEqual([]);

    const ann = page.getByTestId("access-card").filter({ hasText: "Ann Lee" });
    await ann.getByTestId("access-approve").focus();
    await page.keyboard.press("Enter");
    await expect(ann.getByTestId("access-picker")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("p_ann/access-role-viewer");
    expect(await axe(page, "[data-testid=access-requests]")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`access-picker-${lang}-${w}.png`), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(ann.getByTestId("access-picker")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("p_ann/access-approve");

    await ann.getByTestId("access-deny").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("p_ann/access-cancel");
    expect(await axe(page, "[data-testid=access-requests]")).toEqual([]);
    await page.keyboard.press("Escape");
    await expect.poll(() => focused(page)).toBe("p_ann/access-deny");
    await page.keyboard.press("Enter");
    await ann.getByTestId("access-cancel").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("p_ann/access-deny");

    // Answer Ann: focus lands on the card now in her place (Bob), then on the panel once none are left.
    await page.keyboard.press("Enter");
    await ann.getByTestId("access-deny-confirm").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("access-card")).toHaveCount(1);
    await expect.poll(() => focused(page)).toBe("p_bob/access-approve");
    await page.keyboard.press("Enter");
    await page.getByTestId("access-approve-confirm").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("access-requests")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("needs-panel");
  });

  test(`host agent bar ${lang} ${w}: named by its folder, Restart and Unlink hand focus to the bar`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await setLang(page, lang);
    await signInAsOwner(page.request);
    let host: Record<string, unknown> = { folder: "/Users/ann/projects/site", state: "crashed", tmuxSession: "work" };
    let echoId: string | undefined;
    await page.route("**/api/agents", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json() as { agents: Array<Record<string, unknown>> };
      const agents = body.agents.map((a) => {
        if (a.dmId !== ECHO_DM) return a;
        echoId = String(a.id);
        return { ...a, host };
      });
      return route.fulfill({ response: res, json: { ...body, agents } });
    });
    await page.route(/\/api\/agents\/[^/]+\/restart$/, (r) => { host = { ...host, state: "running" }; return r.fulfill({ json: {} }); });
    await page.route(/\/api\/agents\/[^/]+\/host-unlink$/, (r) => { host = { folder: host.folder, state: host.state }; return r.fulfill({ json: { unlinked: true, session: "work" } }); });
    await page.goto(`/c/${ECHO_DM}`);
    const bar = page.getByTestId("host-agent-bar");
    await expect(bar).toBeVisible();
    expect(echoId).toBeDefined();
    await expect(bar).toHaveAccessibleName((await page.getByTestId("host-agent-folder").textContent())!);
    expect(await axe(page, "[data-testid=host-agent-bar]")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`host-bar-${lang}-${w}.png`) });

    await page.getByTestId("host-agent-restart").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("host-agent-restart")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("host-agent-bar");
    await page.getByTestId("host-agent-unlink").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("host-agent-unlink")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("host-agent-bar");
    expect(await axe(page, "[data-testid=host-agent-bar]")).toEqual([]);
  });
}
