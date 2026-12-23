import { expect, test, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #750 follow-up on the page [automapal-orcie-fe-3]: a long skill description shows its start and a More/Less toggle that works
// from the keyboard and has a 24px target, at 1280 and 390, in English and 简体中文. GET /api/local/skills is fed from here (the
// test server has no Claude Code skills); echo is shown as a container agent on the Claude Code runner. Everything else is the real app.
const LONG = `${"Fills in PDF forms, merges files and pulls tables out of scanned pages, ".repeat(3)}then saves the result.`;
const skills = [
  { name: "pdf", source: { kind: "user" }, description: LONG, files: 3, bytes: 2048 },
  { name: "docx", source: { kind: "user" }, description: "Edits Word files.", files: 1, bytes: 512 },
];

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const zh of [false, true]) {
    const L = zh ? { more: "展开", less: "收起" } : { more: "More", less: "Less" };
    test(`skills: description More/Less at ${w}${zh ? " in 简体中文" : ""}`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
        const res = await r.fetch();
        const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
        for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
        await r.fulfill({ response: res, json: body });
      });
      await page.route(/\/api\/local\/skills(\?|$)/, (r) => r.fulfill({ json: { skills, picked: [], folders: [], diff: { added: [], changed: [], removed: [] } } }));
      const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
      await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
      await page.getByTestId("agent-menu").click();
      await page.getByTestId("edit-profile").click();

      const pdf = page.locator('[data-testid="skill"][data-name="pdf"]');
      const docx = page.locator('[data-testid="skill"][data-name="docx"]');
      await expect(docx.getByTestId("skill-desc")).toHaveText("Edits Word files.");
      await expect(docx.getByTestId("skill-desc-more")).toHaveCount(0);

      const toggle = pdf.getByRole("button", { name: L.more, exact: true });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(pdf.getByTestId("skill-desc")).not.toContainText("then saves the result.");
      const box = (await toggle.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(24);
      expect(box.width).toBeGreaterThanOrEqual(24);

      await toggle.focus();
      await page.keyboard.press("Enter");
      const less = pdf.getByRole("button", { name: L.less, exact: true });
      await expect(less).toHaveAttribute("aria-expanded", "true");
      await expect(less).toBeFocused();
      await expect(pdf.getByTestId("skill-desc")).toContainText("then saves the result.");
      await page.keyboard.press("Space");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    });
  }
}
