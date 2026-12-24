// Board #232 [automapal-orcie-fe-4]: file attachments in chat by keyboard, in en and zh-CN at 390 and 1280 px. Attach two files
// in echo's DM; each upload is said in the composer's status region; removing a chip keeps focus on the chip list (then the
// text box); sending by the Send button puts focus back in the text box; the sent image is one tab stop (its caption), not two.
// In each state the page must not scroll sideways, and axe must find nothing when ORCIE_AXE points at axe.min.js.
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
// A 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function check(page: Page, label: string): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect.soft(width, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect.soft(found, `${label}: axe`).toEqual([]);
}
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.getAttribute("data-testid") ?? e?.tagName.toLowerCase() ?? "(none)"; });
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280] as const) {
  test(`chat attachments a11y (${locale}, ${width})`, async ({ page }) => {
    const zh = locale === "zh-CN";
    await page.setViewportSize({ width, height: 844 });
    if (zh) await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await signInAsOwner(page.request);
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    const echo = agents.find((a) => a.id === "echo")!;
    await page.goto(`/c/${echo.dmId}`);
    await expect(page.getByTestId("composer-input")).toBeVisible();

    const tag = `${locale}-${width}-${Date.now()}`;
    await page.getByTestId("composer-attach").focus();
    await page.getByTestId("composer-file").setInputFiles([
      { name: `notes-${tag}.txt`, mimeType: "text/plain", buffer: Buffer.from("launch notes\n") },
      { name: `shot-${tag}.png`, mimeType: "image/png", buffer: PNG },
    ]);
    const chips = page.getByTestId("file-chip");
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(0)).toHaveAttribute("data-state", "done");
    await expect(chips.nth(1)).toHaveAttribute("data-state", "done");
    await expect(page.getByTestId("composer-file-status")).toHaveText(zh ? /^已附加 (notes|shot)-/ : /^(notes|shot)-.* attached$/); // the last upload to finish
    await expect(page.getByRole("list", { name: zh ? "待发送的文件" : "Files to send" })).toBeVisible();
    await check(page, "two files attached");

    // Remove the first chip by keyboard: focus moves to the remaining chip's Remove, not to the page.
    await page.getByTestId("file-chip-remove").first().focus();
    await page.keyboard.press("Enter");
    await expect(chips).toHaveCount(1);
    await expect.poll(() => focused(page)).toBe("file-chip-remove");
    const box = await page.getByTestId("file-chip-remove").boundingBox();
    expect(box!.width, "the Remove button is a 24px target").toBeGreaterThanOrEqual(width === 390 ? 32 : 24);
    expect(box!.height).toBeGreaterThanOrEqual(width === 390 ? 32 : 24);

    // Send by the Send button: focus goes back to the text box.
    await page.getByTestId("composer-input").fill(`The shot ${tag}`);
    await page.getByTestId("composer-send").focus();
    await page.keyboard.press("Enter");
    await expect(chips).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("composer-input");

    // The sent image: one link (its caption) in the tab order; the picture is out of it.
    const file = page.getByTestId("attachment").filter({ hasText: `shot-${tag}.png` });
    await expect(file).toHaveCount(1);
    await expect(file.getByTestId("attachment-image")).toHaveAttribute("tabindex", "-1");
    await expect(file.getByRole("link")).toHaveCount(1);
    // Check right away, with Echo's live row if it is still up (#1022 made it pass axe), then once the reply settles.
    await check(page, "sent");
    await expect(page.getByTestId("activity-row")).toHaveCount(0, { timeout: 30_000 });
    await check(page, "sent, settled");
  });
}
