import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Owner #498 follow-up: the org chart at phone width, in en and zh-CN. Names and roles are never clipped, the chart does not
// overflow, and Edit and ⋯ end at the same right edge on every card, wrapped under the name or not. [automapal-orcie-fe-3]
for (const lang of ["en", "zh-CN"] as const) {
  test(`org chart cards are tidy at 390 px in ${lang}`, async ({ page }) => {
    const session = await signInAsOwner(page.request);
    const headers = { [CSRF]: session.csrfToken };
    const tag = Math.random().toString(36).slice(2, 6);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
    const ids: string[] = [];
    const make = async (name: string) => {
      const r = await page.request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
      expect(r.status(), name).toBe(201);
      const id = ((await r.json()) as { id: string }).id;
      ids.push(id);
      return id;
    };
    try {
      const lead = await make(`Platform-Reliability-Lead-${tag}`);
      const mid = await make(`Database-Migration-Specialist-${tag}`);
      const leaf = await make(`Continuous-Integration-Gardener-${tag}`);
      const role = lang === "en" ? "Keeps the long-running nightly pipelines green and fast" : "负责让长时间运行的夜间构建流水线保持稳定且快速";
      const team = lang === "en" ? "Build, release and developer-experience tooling" : "构建、发布与开发者体验工具团队";
      await page.request.patch(`/api/agents/${lead}`, { data: { profile: { role }, org: { team } }, headers });
      await page.request.patch(`/api/agents/${mid}`, { data: { profile: { role }, org: { manager: lead, team } }, headers });
      await page.request.patch(`/api/agents/${leaf}`, { data: { profile: { role }, org: { manager: mid, team } }, headers });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/org");
      await expect(page.locator(`[data-testid="org-node"][data-id="${leaf}"]`)).toBeVisible();
      const m = await page.evaluate(() => {
        const org = document.querySelector(".org")!;
        const clipped = [...document.querySelectorAll(".onode-text b, .onode-text small")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
        const cards = [...document.querySelectorAll(".onode-card")].map((c) => {
          const cr = c.getBoundingClientRect();
          const acts = c.querySelector(".onode-actions")?.getBoundingClientRect();
          return { gap: acts ? Math.round(cr.right - acts.right) : null, over: cr.right > org.getBoundingClientRect().right + 1 };
        });
        return { clipped, overflow: org.scrollWidth > org.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth, cards };
      });
      expect({ clipped: m.clipped, overflow: m.overflow }).toEqual({ clipped: [], overflow: false });
      expect(m.cards.filter((c) => c.over)).toEqual([]);
      const gaps = new Set(m.cards.filter((c) => c.gap !== null).map((c) => c.gap));
      expect([...gaps], "Edit and ⋯ end at one right edge on every card").toHaveLength(1);
      await page.screenshot({ path: test.info().outputPath(`org-phone-${lang}.png`), fullPage: true });
    } finally {
      for (const id of ids.reverse()) await page.request.delete(`/api/agents/${id}`, { headers });
    }
  });
}
