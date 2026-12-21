import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// U3 org chart (web-ui-parity): You at the top, every agent under it (no manager field in the contract yet),
// /org survives a reload, and clicking an agent opens its direct message. Screenshots at 1280 and 390 px for review.

type Agent = { id: string; name: string; dmId: string };

test("org chart lists every agent under You and opens the DM on click", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  await page.goto("/");
  const list = async () => ((await (await page.request.get("/api/agents")).json()) as { agents: Agent[] }).agents;
  // The nesting below needs two workers; a fresh data dir has one, so this test makes what it needs instead of relying on an earlier spec.
  for (let n = (await list()).filter((a) => (a as { role?: string }).role !== "hr").length; n < 2; n++) {
    const r = await page.request.post("/api/agents", { data: { name: `OrgSpec${Date.now()}${n}`, providerId: "fake" }, headers: { [CSRF]: session.csrfToken }, timeout: 20_000 });
    expect(r.status()).toBe(201);
  }
  const agents = await list();
  expect(agents.length).toBeGreaterThan(0);
  // Bounded on purpose: on a loaded box this step once sat for the whole test timeout with Home on screen and no error;
  // with a limit it fails in 20 s and the call log says what the click was waiting on.
  await expect(page.getByTestId("open-org")).toBeVisible();
  await page.getByTestId("open-org").click({ timeout: 20_000 });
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
  const report = workers[1]!;
  const card = (id: string) => page.locator(`li:has(> .onode-card [data-testid="org-node"][data-id="${id}"])`);
  // QA: whatever fails on the way, the finally puts the report back under You, so a failed run can't leave a manager behind
  // for the next spec (the UI reset below is part of the test; the API one in the finally is the safety net).
  try {
    await card(report.id).getByTestId("org-edit").first().click();
    // The select offers only agents that aren't below the report, and earlier specs may have left a chain, so the boss is
    // taken from what it offers (a fixed id once hung selectOption for the whole test timeout on an option that wasn't there).
    const offered = await page.getByTestId("org-manager").locator("option").evaluateAll((o) => o.map((e) => (e as HTMLOptionElement).value));
    const bossId = offered.find((v) => workers.some((w) => w.id === v && w.id !== report.id));
    expect(bossId, `a worker offered as manager among ${offered.join(", ")}`).toBeTruthy();
    const boss = { id: bossId! };
    await page.getByTestId("org-manager").selectOption(boss.id, { timeout: 15_000 });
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
  } finally {
    await page.request.patch(`/api/agents/${report.id}`, { data: { org: { manager: "", team: "" } }, headers: { [CSRF]: session.csrfToken } }).catch(() => undefined);
    await page.setViewportSize({ width: 1280, height: 800 });
  }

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
  const reports: string[] = [];
  // QA: everyone goes back under You in the finally, pass or fail, so a failed run can't leave this chain for the next spec.
  try {
    expect((await page.request.patch(`/api/agents/${lead}`, { data: { profile: { role: "Head of site reliability for builds and releases" }, org: { team: "Build, release and developer-experience tooling" } }, headers })).status()).toBe(200);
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
    // The owner: "org chart still gets cutoff, I dont want the window in a window that requires scroller". The same agents as
    // one deep chain (lead, then each report under the one before: five levels under You), from a wide window down to a
    // narrow one: every card stays inside the chart, the chart has no scroller of its own, and the page does not scroll
    // sideways. Before the fix, 800 and 700 px cut cards off on the right. (Reuses these agents: hires are capped per hour.)
    for (let i = 1; i < reports.length; i++) {
      expect((await page.request.patch(`/api/agents/${reports[i]}`, { data: { org: { manager: reports[i - 1]! } }, headers })).status()).toBe(200);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/org");
    const deepest = page.locator(`[data-testid="org-node"][data-id="${reports[reports.length - 1]}"]`);
    await expect(deepest).toBeVisible();
    expect(await deepest.evaluate((e) => { let n = 0; for (let x = e.closest("li"); x; x = x.parentElement?.closest("li") ?? null) n++; return n; }), "five levels under You").toBe(6);
    for (const width of [1280, 1024, 800, 700, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(deepest).toBeAttached();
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
    // The owner's screenshot: the deepest card's ⋯ menu was cut off by the page and slid under the sidebar. It must sit
    // wholly inside the window, and right of the sidebar when the sidebar shows.
    const deepCard = page.locator(`li:has(> .onode-card [data-testid="org-node"][data-id="${reports[reports.length - 1]}"])`);
    const menuButton = deepCard.locator("> .onode-card").getByTestId("agent-menu");
    await expect(menuButton).toHaveCount(1);
    {
      await menuButton.scrollIntoViewIfNeeded();
      await menuButton.click();
      const menu = page.locator('.agent-menu-list[data-placed="true"]');
      await expect(menu).toBeVisible();
      const box = (await menu.boundingBox())!;
      const side = await page.locator(".sidebar").isVisible() ? (await page.locator(".sidebar").boundingBox())! : undefined;
      const view = page.viewportSize()!;
      expect({ inWindow: box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 0.5 && box.y + box.height <= view.height + 0.5,
        clearOfSidebar: !side || box.x >= side.x + side.width - 0.5 }, `menu at ${width} px`).toEqual({ inWindow: true, clearOfSidebar: true });
      await page.keyboard.press("Escape");
      await expect(page.locator(".agent-menu-list")).toHaveCount(0);
    }
      await page.screenshot({ path: test.info().outputPath(`org-deep-${width}.png`), fullPage: true });
    }
  } finally {
    for (const id of [...reports, lead]) await page.request.patch(`/api/agents/${id}`, { data: { org: { manager: "", team: "" } }, headers }).catch(() => undefined);
  }
});


// Lead's ask: the cards were ragged, each as wide as its own name and role. Every card in a list of siblings (one row of the
// chart) is now the same width, in light and dark, on a desktop and at 390 px. It hires no one (hires are capped per hour):
// HR's short card sits in the top row beside an agent given a long role for the test, which was wider before the fix.
test("org chart cards in a row are all the same width, light and dark, at 1280 and 390", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const headers = { [CSRF]: session.csrfToken };
  type Full = Agent & { role?: string; profile?: { role?: string }; org?: { manager?: string; managerPerson?: string } };
  const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: Full[] }).agents;
  const other = agents.find((a) => a.role !== "hr" && !a.org?.manager && !a.org?.managerPerson);
  expect(agents.some((a) => a.role === "hr"), "HR is on the chart").toBe(true);
  expect(other, "an agent in the top row").toBeDefined();
  const before = other!.profile?.role ?? "";
  try {
    expect((await page.request.patch(`/api/agents/${other!.id}`, { data: { profile: { role: "Reviews every pull request before it merges" } }, headers })).status()).toBe(200);
    await page.goto("/org");
    await expect(page.locator(`[data-testid="org-node"][data-id="${other!.id}"]`)).toContainText("Reviews every pull request");
    for (const scheme of ["light", "dark"] as const) {
      // Load the page in the scheme: switching it on a loaded page left the card buttons in the old colours in screenshots.
      await page.emulateMedia({ colorScheme: scheme });
      await page.reload();
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(page.getByTestId("org-chart")).toBeVisible();
        const ragged = await page.evaluate(() => [...document.querySelectorAll(".org ul")].flatMap((ul) => {
          const w = [...ul.children].map((li) => li.querySelector(":scope > .onode-card, :scope > .onode-you")?.getBoundingClientRect().width)
            .filter((x): x is number => x !== undefined).map((x) => Math.round(x));
          return w.length > 1 && Math.max(...w) - Math.min(...w) > 1 ? [w] : [];
        }));
        await page.screenshot({ path: test.info().outputPath(`org-even-${scheme}-${width}.png`), fullPage: true });
        expect.soft(ragged, `sibling card widths, ${scheme} at ${width} px`).toEqual([]);
      }
    }
  } finally {
    await page.emulateMedia({ colorScheme: null });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.request.patch(`/api/agents/${other!.id}`, { data: { profile: { role: before } }, headers }).catch(() => undefined);
  }
});
