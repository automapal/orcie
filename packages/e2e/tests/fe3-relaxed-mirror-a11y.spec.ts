import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// RelaxedChat + MirrorBar a11y [automapal-orcie-fe-3] (lead #343), en + zh-CN at 1280 and 390, light and dark. The relaxed bar
// hands focus on at every step (Change → the picked mode, Save that asks → "Relax this chat", the ask's Cancel → Save, Cancel and
// Escape → Change), and a failed save keeps focus on the pressed button. The mirror's Remove and Leave keep focus when they fail
// (native disabled while busy dropped it to the page). The chat's relaxed setting and the mirror are route mocks (shaped like the
// server's), so the shared server's whole-Orcie switch is never touched. The bar line, the mirror line and the host tool label
// are checked at 4.5:1. Set ORCIE_AXE_JS to an axe.min.js to scan; without it the spec checks focus, names, contrast and layout.

const LANGS = ["en", "zh-CN"] as const;
const SIZES = [[1280, 800], [390, 844]] as const;
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return !el || el === document.body ? "body" : el.getAttribute("data-testid") ?? el.tagName.toLowerCase();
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

/** The text's contrast with the first painted background behind it (rgb() or color(srgb …), as Chromium computes color-mix). */
const contrast = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const parse = (s: string): [number, number, number, number] => {
    const m = /^rgba?\(([^)]+)\)$/.exec(s);
    if (m) { const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0]!, p[1]!, p[2]!, p[3] ?? 1]; }
    const c = /^color\(srgb ([^)]+)\)$/.exec(s);
    if (c) { const p = c[1]!.split(/[ /]+/).filter(Boolean).map(Number); return [p[0]! * 255, p[1]! * 255, p[2]! * 255, p[3] ?? 1]; }
    throw new Error(`colour ${s}`);
  };
  const lum = ([r, g, b]: number[]) => {
    const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
  };
  const fg = parse(getComputedStyle(el).color);
  let bg: number[] = [255, 255, 255, 1];
  for (let n: Element | null = el; n; n = n.parentElement) {
    const b = parse(getComputedStyle(n).backgroundColor);
    if (b[3] > 0) { bg = b; break; }
  }
  const [a, b] = [lum(fg), lum(bg)];
  return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
});

for (const lang of LANGS) for (const [w, h] of SIZES) for (const scheme of ["light", "dark"] as const) {
  test(`relaxed chat ${lang} ${w} ${scheme}: every step hands focus on, a failed save keeps it, 4.5:1`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.emulateMedia({ colorScheme: scheme });
    await setLang(page, lang);
    await signInAsOwner(page.request);
    let relaxed = { mode: "default", effective: true };
    let fail = false;
    let dm: Record<string, unknown> | undefined;
    await page.route("**/api/conversations", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { conversations: Array<Record<string, unknown>> };
      const conversations = body.conversations.map((c) => c.id === ECHO_DM ? (dm = { ...c, relaxed }) : c);
      await r.fulfill({ response: res, json: { ...body, conversations } });
    });
    await page.route(`**/api/conversations/${ECHO_DM}/relaxed`, async (r) => {
      if (r.request().method() !== "PUT") return r.fallback();
      await new Promise((ok) => setTimeout(ok, 400));
      if (fail) return r.fulfill({ status: 500, json: { error: "x" } });
      const mode = (r.request().postDataJSON() as { mode: string }).mode;
      relaxed = { mode, effective: mode !== "off" };
      return r.fulfill({ json: { ...dm, relaxed } });
    });
    await page.goto(`/c/${ECHO_DM}`);
    const bar = page.getByTestId("chat-relaxed");
    await expect(bar).toBeVisible();
    await expect(bar.getByTestId("chat-relaxed-line")).toHaveAttribute("role", "status");
    expect(await contrast(page, "[data-testid=chat-relaxed-line]")).toBeGreaterThanOrEqual(4.5);
    expect(await axe(page, "[data-testid=chat-relaxed]")).toEqual([]);

    await bar.getByTestId("chat-relaxed-change").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("chat-relaxed-default");
    expect(await axe(page, "[data-testid=chat-relaxed]")).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(bar.getByTestId("chat-relaxed-pick")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("chat-relaxed-change");

    // Off is saved straight away (no ask), and focus comes back to Change.
    await page.keyboard.press("Enter");
    await bar.getByTestId("chat-relaxed-off").check();
    await bar.getByTestId("chat-relaxed-save").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("chat-relaxed-change");
    await expect(bar.getByTestId("chat-relaxed-pick")).toHaveCount(0);
    expect(await contrast(page, "[data-testid=chat-relaxed-line]")).toBeGreaterThanOrEqual(4.5);

    // Back to relaxed asks first: focus on "Relax this chat"; the ask's Cancel goes back to Save, Cancel to Change.
    await page.keyboard.press("Enter");
    await bar.getByTestId("chat-relaxed-on").check();
    await bar.getByTestId("chat-relaxed-save").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("chat-relaxed-confirm-yes");
    expect(await axe(page, "[data-testid=chat-relaxed]")).toEqual([]);
    expect(await noSideways(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`relaxed-ask-${lang}-${w}-${scheme}.png`) });
    await bar.getByTestId("chat-relaxed-confirm-no").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("chat-relaxed-save");
    await bar.getByTestId("chat-relaxed-cancel").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("chat-relaxed-change");

    // A save that fails keeps focus on the pressed button, next to the error.
    fail = true;
    await page.keyboard.press("Enter");
    await bar.getByTestId("chat-relaxed-on").check();
    await bar.getByTestId("chat-relaxed-save").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("chat-relaxed-confirm-yes");
    await page.keyboard.press("Enter");
    await expect(bar.getByTestId("chat-relaxed-confirm-yes")).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("chat-relaxed-confirm-yes");
    await expect(bar.getByTestId("chat-relaxed-error")).toHaveAttribute("role", "alert");
    expect(await focused(page)).toBe("chat-relaxed-confirm-yes");
  });

  test(`mirror ${lang} ${w} ${scheme}: a failed Remove or Leave keeps focus, 4.5:1`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.emulateMedia({ colorScheme: scheme });
    await setLang(page, lang);
    await signInAsOwner(page.request);
    const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
    const room = list.conversations.find((c) => c.kind === "room");
    test.skip(!room, "this server has no room");
    const mirror = { hostOrg: "Acme", state: "active", agents: [{ agentId: "a-mina", name: "Mina" }],
      hostActivity: [{ agentId: "scout1", name: "Scout", state: "working", tool: "bash" }] };
    await page.route("**/api/conversations", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { conversations: { id: string }[] };
      const conversations = body.conversations.map((c) => c.id === room!.id ? { ...c, mirror } : c);
      await r.fulfill({ response: res, json: { ...body, conversations } });
    });
    await page.route(/\/api\/conversations\/[^/]+\/mirror\//, async (r) => {
      await new Promise((ok) => setTimeout(ok, 400));
      return r.fulfill({ status: 500, json: { error: "x" } });
    });
    await page.goto(`/c/${room!.id}`);
    await expect(page.getByTestId("mirror-line")).toContainText("Acme");
    expect(await contrast(page, "[data-testid=mirror-line]")).toBeGreaterThanOrEqual(4.5);
    await page.getByTestId("mirror-menu").click();
    await page.getByTestId("mirror-menu-agents").click();
    await expect(page.getByTestId("mirror-host-tool")).toBeVisible();
    expect(await contrast(page, "[data-testid=mirror-host-tool]")).toBeGreaterThanOrEqual(4.5);
    expect(await axe(page, "[data-testid=mirror-menu-panel]")).toEqual([]);
    expect(await noSideways(page)).toBe(true);

    for (const id of ["mirror-remove", "mirror-leave"]) {
      await page.getByTestId(id).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(id)).toHaveAttribute("aria-disabled", "true");
      expect(await focused(page)).toBe(id);
      await expect(page.getByTestId("mirror-error")).toHaveAttribute("role", "alert");
      await expect(page.getByTestId(id)).toHaveAttribute("aria-disabled", "false");
      expect(await focused(page)).toBe(id);
    }
    expect(await axe(page, "[data-testid=mirror-menu-panel]")).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`mirror-error-${lang}-${w}-${scheme}.png`) });
  });
}
