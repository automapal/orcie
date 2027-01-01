import { expect, test } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #393: the Agents overview. Open it from the sidebar, switch a seeded Claude agent's model inline (the same PUT /resources as
// its settings, a model change only stores), and see its usage row. Author: automapal-orcie-frontend.
test("Agents overview: open the page, switch a model, see the usage row", async ({ page }) => {
  await signInAsOwner(page.request);
  const name = `Ov ${Date.now().toString(36)}`;
  const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(seeded.status()).toBe(201);
  const agent = await seeded.json() as { id: string };
  await page.goto("/");
  await page.getByTestId("open-agents").click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByTestId("agents-overview")).toBeVisible();
  const row = page.getByTestId(`overview-row-${agent.id}`);
  await expect(row).toBeVisible();
  await expect(row.getByTestId(`overview-usage-${agent.id}-7d`)).toBeVisible();
  await expect(row.getByTestId(`overview-work-${agent.id}`)).toBeVisible();
  await row.getByTestId(`overview-model-${agent.id}`).selectOption("claude/opus");
  // #393: the longest model label is not cut off in the menu at 1280.
  const fit = await row.getByTestId(`overview-model-${agent.id}`).evaluate((el) => {
    const s = getComputedStyle(el as HTMLSelectElement);
    const c = document.createElement("canvas").getContext("2d")!;
    c.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const text = (el as HTMLSelectElement).selectedOptions[0]?.text ?? "";
    return { text, textW: c.measureText(text).width, width: el.getBoundingClientRect().width, padL: parseFloat(s.paddingLeft), padR: parseFloat(s.paddingRight) };
  });
  expect(fit.text).toBe("Opus 5.6: strongest, slowest");
  expect(fit.width - fit.padL - fit.padR).toBeGreaterThanOrEqual(fit.textW + 24);
  await row.getByTestId(`overview-save-${agent.id}`).click();
  await expect(row.getByTestId(`overview-confirm-${agent.id}`)).toBeHidden();
  await expect.poll(async () => ((await (await page.request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === agent.id) as { model: string }).model).toBe("opus");
  await page.reload();
  await expect(page.getByTestId(`overview-model-${agent.id}`)).toHaveValue("claude/opus");
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

// #393 Work done: the 7-day counts from GET /api/agents/activity (mocked until the server has it), a dash for a null PR count,
// and "Not available yet" when the endpoint is missing. Author: automapal-orcie-frontend.
async function seedAgent(page: import("@playwright/test").Page, label: string) {
  const name = `${label} ${Date.now().toString(36)}`;
  const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(seeded.status()).toBe(201);
  return await seeded.json() as { id: string };
}

test("Agents overview: Work done shows the counts and a dash for a null PR count", async ({ page }) => {
  await signInAsOwner(page.request);
  const agent = await seedAgent(page, "OvWork");
  const asked: string[] = [];
  await page.route("**/api/agents/activity*", (route) => { asked.push(route.request().url()); return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ agents: [{ agentId: agent.id, name: "x", retired: false, messages: 12, turns: 1, actions: 9, tasksDone: 3, prsLinked: null }] }) }); });
  await page.goto("/agents");
  await expect(page.getByTestId(`overview-work-text-${agent.id}`)).toHaveText("Last 7 days: Messages 12 · Turns 1 · Actions 9 · Tasks done 3 · PRs linked —");
  const counts = page.getByTestId(`overview-work-text-${agent.id}`).locator(".ov-count");
  await expect(counts).toHaveText(["Messages 12", "Turns 1", "Actions 9", "Tasks done 3", "PRs linked —"]);
  expect(await counts.first().evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("nowrap");
  await expect(page.getByTestId(`overview-sense-${agent.id}`)).toHaveText("Quiet when it should be NO_REPLY — · Agent-only runs 0 · since the server started");
  // Since #1998 Work done asks for today, 7d and 30d; the row shows the 7-day counts.
  expect(asked.some((u) => u.includes("range=7d")), asked.join(" ")).toBe(true);
});

test("Agents overview: Work done says Not available yet when the endpoint returns 404", async ({ page }) => {
  await signInAsOwner(page.request);
  const agent = await seedAgent(page, "OvNoWork");
  await page.route("**/api/agents/activity*", (route) => route.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
  await page.goto("/agents");
  await expect(page.getByTestId(`overview-work-${agent.id}`)).toContainText("Not available yet");
});

test("Agents overview: Work done says Not available yet, not zeros, when the reply has no agents list", async ({ page }) => {
  await signInAsOwner(page.request);
  const agent = await seedAgent(page, "OvBadWork");
  await page.route("**/api/agents/activity*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto("/agents");
  await expect(page.getByTestId(`overview-work-${agent.id}`)).toContainText("Not available yet");
});
