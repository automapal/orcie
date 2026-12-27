import { expect, test, type Locator } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #345 UI review [automapal-orcie-fe-2]: the Agents overview at 390 and 1280.
// - The usage ranges (Today, 7 days, 30 days) stay on one row on a phone, not one range per line.
// - A wrapped "Work done" or "Quiet when…" line never starts with the "·" separator: it stays with the count before it.

/** The "·" characters of the element that begin a rendered line (nothing but spaces before them on that line). */
const leadingDots = (el: Locator) => el.evaluate((root) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const chars: { ch: string; top: number; left: number }[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      if (/\s|\u2060/.test(text[i]!)) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1);
      const b = r.getClientRects()[0]; if (b) chars.push({ ch: text[i]!, top: b.top, left: b.left });
    }
  }
  return chars.filter((c, i) => c.ch === "·" && i > 0 && c.top > chars[i - 1]!.top + 2).map((c, i) => `dot ${i} at ${Math.round(c.left)},${Math.round(c.top)}`);
});

test("Agents overview: ranges stay on one row at 390, and no wrapped line starts with ·", async ({ page }) => {
  await signInAsOwner(page.request);
  const seeded = await page.request.post("/api/test/seed-agent", { data: { name: `Ui345 ${Date.now().toString(36)}`, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(seeded.status()).toBe(201);
  const { id } = await seeded.json() as { id: string };
  // Long counts, so the lines wrap at both widths.
  await page.route("**/api/agents/activity*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ agents: [{ agentId: id, name: "x", retired: false, messages: 123456, turns: 23456, actions: 345678, tasksDone: 4567, prsLinked: 5678, replyTurns: 98765, noReplyTurns: 12345, noReplyRate: 0.125, agentOnlyRuns: 4321 }] }) }));
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/agents");
    const work = page.getByTestId(`overview-work-text-${id}`), sense = page.getByTestId(`overview-sense-${id}`);
    await expect(work).toContainText("Messages 123456");
    await expect(sense).toContainText("4321");
    expect({ width, work: await leadingDots(work), sense: await leadingDots(sense) }).toEqual({ width, work: [], sense: [] });
    const tops = await Promise.all(["today", "7d", "30d"].map(async (r) => Math.round((await page.getByTestId(`overview-usage-${id}-${r}`).boundingBox())!.y)));
    expect({ width, tops }).toEqual({ width, tops: [tops[0], tops[0], tops[0]] });
  }
});
