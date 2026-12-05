import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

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

// The commander's #94 review: the owner's team has long hyphenated names, long roles and teams, and a lead with four
// reports. With short names the clip check passes whether or not the fix is in, so this builds that shape on its own.
test("org chart keeps long names, roles and teams whole under a lead with four reports, at 1280 and 390", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const headers = { [CSRF]: session.csrfToken };
  const tag = Math.random().toString(36).slice(2, 6);
  const make = async (name: string) => {
    const r = await page.request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
    expect(r.status(), name).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  const lead = await make(`Platform-Reliability-Lead-Night-${tag}`); // 36 characters, no spaces to break on
  expect((await page.request.patch(`/api/agents/${lead}`, { data: { profile: { role: "Head of site reliability for builds and releases" }, org: { team: "Build, release and developer-experience tooling" } }, headers })).status()).toBe(200);
  const reports: string[] = [];
  for (const n of ["Frontend-Accessibility-Reviewer", "Database-Migration-Specialist", "Incident-Response-Coordinator", "Continuous-Integration-Gardener"]) {
    const id = await make(`${n}-${tag}`.slice(0, 40));
    expect((await page.request.patch(`/api/agents/${id}`, { data: { profile: { role: "Keeps the long-running nightly pipelines green and fast" }, org: { manager: lead, team: "Build, release and developer-experience tooling" } }, headers })).status()).toBe(200);
    reports.push(id);
  }
  await page.goto("/org");
  await expect(page.getByTestId("org-chart")).toBeVisible();
  const leadCard = page.locator(`li:has(> .onode-card [data-testid="org-node"][data-id="${lead}"])`);
  for (const id of reports) await expect(leadCard.locator(`ul [data-testid="org-node"][data-id="${id}"]`)).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(leadCard.getByTestId("org-node").first()).toBeVisible();
    const cut = await page.evaluate(() => {
      const org = document.querySelector(".org")!;
      const clipped = [...document.querySelectorAll(".onode-text b, .onode-text small")]
        .filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
      return { clipped, overflow: org.scrollWidth > org.clientWidth + 1 };
    });
    expect(cut, `long names at ${width} px`).toEqual({ clipped: [], overflow: false });
    await page.screenshot({ path: test.info().outputPath(`org-long-${width}.png`), fullPage: true });
  }
  // Leave the chart as it was: everyone back under You.
  for (const id of [...reports, lead]) expect((await page.request.patch(`/api/agents/${id}`, { data: { org: { manager: "", team: "" } }, headers })).status()).toBe(200);
});

// The owner: "org chart still gets cutoff, I dont want the window in a window that requires scroller". A deep chain (six
// levels of long names) at desktop widths down to a narrow window: every card stays inside the chart, the chart has no
// scroller of its own, and the page does not scroll sideways. Before the fix, 800 and 700 px cut cards off on the right.
test("a six-level chain fits the window at every width, with no scroller inside the page", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const headers = { [CSRF]: session.csrfToken };
  const tag = Math.random().toString(36).slice(2, 6);
  const chain: string[] = [];
  for (const n of ["Chief-Platform-Operations-Lead", "Release-Engineering-Manager", "Marketing-Content-Strategist", "Quality-And-Security-Reviewer", "Frontend-Accessibility-Reviewer", "Database-Migration-Specialist"]) {
    const r = await page.request.post("/api/agents", { data: { name: `${n}-${tag}`.slice(0, 40), providerId: "fake" }, headers });
    expect(r.status(), n).toBe(201);
    const id = ((await r.json()) as { id: string }).id;
    const org = chain.length > 0 ? { manager: chain[chain.length - 1]!, team: "Build, release and developer-experience tooling" } : { team: "Platform" };
    expect((await page.request.patch(`/api/agents/${id}`, { data: { profile: { role: "Keeps the long-running nightly pipelines green and fast" }, org }, headers })).status()).toBe(200);
    chain.push(id);
  }
  await page.goto("/org");
  await expect(page.locator(`[data-testid="org-node"][data-id="${chain[5]}"]`)).toBeVisible();
  for (const width of [1280, 1024, 800, 700, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.locator(`[data-testid="org-node"][data-id="${chain[5]}"]`)).toBeAttached();
    const fit = await page.evaluate(() => {
      const org = document.querySelector(".org")!;
      const right = org.getBoundingClientRect().right + 1;
      const past = [...document.querySelectorAll(".onode-card, .onode-you")].filter((e) => e.getBoundingClientRect().right > right).map((e) => e.textContent);
      const clipped = [...document.querySelectorAll(".onode-text b, .onode-text small")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
      const scroller = ["auto", "scroll"].includes(getComputedStyle(org).overflowX);
      const pageSideways = document.documentElement.scrollWidth > window.innerWidth + 1 || [...document.querySelectorAll(".org-page")].some((p) => p.scrollWidth > p.clientWidth + 1);
      return { past, clipped, scroller, pageSideways };
    });
    expect(fit, `deep chain at ${width} px`).toEqual({ past: [], clipped: [], scroller: false, pageSideways: false });
    await page.screenshot({ path: test.info().outputPath(`org-deep-${width}.png`), fullPage: true });
  }
  for (const id of chain) expect((await page.request.patch(`/api/agents/${id}`, { data: { org: { manager: "", team: "" } }, headers })).status()).toBe(200);
});
