// #263 [automapal-orcie-fe]: three Settings details left over from #257, checked in zh-CN at a phone and a desktop width,
// in light and dark. Safety leaves a section's worth of space above the service agent form, the Connections intro uses
// the same small text as the other intros, and no small print ends with a single character on a line of its own.
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

async function open(page: Page, width: number, scheme: "light" | "dark", section: string) {
  await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(`/settings/${section}`);
}

// The lines a block of small print ends with: the characters on its last line, punctuation left out.
// A character starts a new line only when it sits below the line so far. Latin and Chinese glyphs come from different
// fonts on some machines (macOS), so their boxes on one line have different tops; grouping by exact top split one line
// into several there and flagged "）。" as a last line of its own (#263 r2 [automapal-orcie-fe-2]).
async function shortLastLines(page: Page) {
  return page.locator(".admin-sub").evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetParent).flatMap((el) => {
    const lines: { bottom: number; text: string }[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const s = n.textContent ?? "";
      for (let i = 0; i < s.length; i++) {
        const ch = s[i] ?? "";
        if (!ch.trim()) continue;
        const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1);
        const b = r.getClientRects()[0];
        if (!b) continue;
        const line = lines[lines.length - 1];
        if (line && b.top < line.bottom - 2) { line.text += ch; line.bottom = Math.max(line.bottom, b.bottom); }
        else lines.push({ bottom: b.bottom, text: ch });
      }
    }
    const last = lines.length < 2 ? undefined : lines[lines.length - 1]?.text;
    if (last === undefined) return [];
    return last.replace(/[。，、；：！？）」.,)]/g, "").length <= 1 ? [`${last} ← ${(el.textContent ?? "").slice(0, 30)}`] : [];
  }));
}

test.beforeEach(async ({ page }) => {
  await signInAsOwner(page.request);
  await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* storage off */ } });
});

for (const scheme of ["light", "dark"] as const) for (const width of [390, 1280]) {
  test(`p263 zh-CN ${scheme} ${width}: Safety spaces out the service agent form`, async ({ page }) => {
    await open(page, width, scheme, "safety");
    const host = page.getByTestId("host-agents-section");
    const form = page.getByTestId("connected-agents-section");
    await expect(form.getByText("连接服务代理")).toBeVisible();
    // Both parts load on their own, so the space is measured once both are in place.
    await expect.poll(async () => {
      const above = await host.locator(":scope > :last-child").boundingBox();
      const title = await form.locator(":scope > :first-child").boundingBox();
      return above && title ? Math.round(title.y - (above.y + above.height)) : -1;
    }).toBeGreaterThanOrEqual(22);
  });

  test(`p263 zh-CN ${scheme} ${width}: the Connections intro matches the other intros`, async ({ page }) => {
    await open(page, width, scheme, "connections");
    const lead = page.getByText("把这个 Orcie 连接到 Automapal 云", { exact: false }).first();
    await expect(lead).toBeVisible();
    const size = (l: typeof lead) => l.evaluate((el) => getComputedStyle(el).fontSize);
    expect(await size(lead)).toBe(await size(page.getByTestId("cloud-trust")));
    expect(await size(lead)).toBe(await size(page.getByText("把这个 Orcie 与私有网络", { exact: false }).first()));
  });

  test(`p263 zh-CN ${scheme} ${width}: small print never ends on a lone character`, async ({ page }) => {
    // Each section is read once the small print it is known for has loaded.
    const shown: Record<string, string> = { account: "google-status", providers: "provider-hint-claude", connectors: "connectors-settings-needs2fa",
      safety: "connected-agents-section", connections: "cloud-trust", usage: "usage-note", export: "export-needs-2fa" };
    for (const [section, testid] of Object.entries(shown)) {
      await open(page, width, scheme, section);
      await expect(page.getByTestId(testid).first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await shortLastLines(page), section).toEqual([]);
    }
  });
}
