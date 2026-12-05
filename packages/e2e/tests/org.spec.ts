import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// U3 org chart (web-ui-parity): You at the top, every agent under it (no manager field in the contract yet),
// /org survives a reload, and clicking an agent opens its direct message. Screenshots at 1280 and 390 px for review.

type Agent = { id: string; name: string; dmId: string };

test("org chart lists every agent under You and opens the DM on click", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: Agent[] }).agents;
  expect(agents.length).toBeGreaterThan(0);
  await page.getByTestId("open-org").click();
  await expect(page).toHaveURL(/\/org$/);
  await expect(page.getByTestId("org-chart")).toBeVisible();
  await expect(page.getByTestId("org-you")).toContainText(`${agents.length} ${agents.length === 1 ? "agent" : "agents"}`);
  await expect(page.getByTestId("org-node")).toHaveCount(agents.length);
  await page.screenshot({ path: test.info().outputPath("org-1280.png"), fullPage: true });

  await page.reload();
  await expect(page.getByTestId("org-chart")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("org-chart")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("org-390.png"), fullPage: true });

  await page.setViewportSize({ width: 1280, height: 800 });
  // Set a manager in the chart: the second worker reports to the first, and its card moves under it.
  const workers = agents.filter((a) => (a as { role?: string }).role !== "hr");
  const [boss, report] = [workers[0]!, workers[1]!];
  const card = (id: string) => page.locator(`li:has(> .onode-card [data-testid="org-node"][data-id="${id}"])`);
  await card(report.id).getByTestId("org-edit").first().click();
  await page.getByTestId("org-manager").selectOption(boss.id);
  await page.getByTestId("org-team").fill("Platform");
  await page.getByTestId("org-save").click();
  await expect(page.getByTestId("org-form")).toHaveCount(0);
  await expect(card(boss.id).locator(`ul [data-testid="org-node"][data-id="${report.id}"]`)).toBeVisible();
  await expect(card(report.id).getByTestId("org-node").first()).toContainText("team Platform");
  await page.screenshot({ path: test.info().outputPath("org-nested-1280.png"), fullPage: true });
  // Nothing on a card is cut off, on a desktop or a phone: names and roles wrap, and the chart needs no sideways scroll.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(card(report.id).getByTestId("org-node").first()).toBeVisible();
    const cut = await page.evaluate(() => {
      const org = document.querySelector(".org")!;
      const clipped = [...document.querySelectorAll(".onode-text b, .onode-text small")]
        .filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
      return { clipped, overflow: org.scrollWidth > org.clientWidth + 1 };
    });
    expect(cut, `org chart at ${width} px`).toEqual({ clipped: [], overflow: false });
  }
  await page.screenshot({ path: test.info().outputPath("org-nested-390.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  // And back to You, so the run leaves the data as it found it.
  await card(report.id).getByTestId("org-edit").first().click();
  await page.getByTestId("org-manager").selectOption("");
  await page.getByTestId("org-team").fill("");
  await page.getByTestId("org-save").click();
  await expect(page.getByTestId("org-form")).toHaveCount(0);

  const first = agents[0]!;
  await page.locator(`[data-testid="org-node"][data-id="${first.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/c/${first.dmId}$`));
});
