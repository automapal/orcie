// #1324 [automapal-orcie-fe-2]: D125 on the page, a server of its own. Pat joins with a DM to Dev and the owner makes Pat Dev's
// manager. In the DM, Pat opens Dev's profile from the header: history and held proposals with Reject only (no Approve, no
// Revert) and the owner's runbook read only (no New/Save/Delete, the text cannot be typed in). A Reject the server refuses with
// 403 cannot_send turns the page read-only and says so. Held proposals have no seeding route, so they are answered here with
// the contract's shapes; sign-in, the DM, the manager grant, history and runbooks are the server's. At 1280 en and 390 zh-CN.
import { expect, test, type Route } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

const srv = ownServer("p1324-manager-profile");
const overflow = (p: import("@playwright/test").Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("#1324 a manager reads a managed agent's profile", () => {
  test.describe.configure({ mode: "serial" });
  let path = "", agentId = "";
  test.beforeAll(async ({ browser }) => {
    await srv.setup();
    const { request, cookies, csrf } = await srv.owner();
    const headers = { [CSRF]: csrf };
    const r = await request.post("/api/agents", { data: { name: "Dev", providerId: "fake" }, headers });
    expect(r.status()).toBe(201);
    agentId = ((await r.json()) as { id: string }).id;
    expect((await request.put(`/api/agents/${agentId}/runbooks/deploy`, { data: { text: "# Deploy\nRun tests." }, headers })).status()).toBe(200);
    const ctx = await browser.newContext();
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    await page.goto(`${srv.base()}/people`);
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("access-role-member").click();
    await links.getByTestId("access-agent").first().check();
    await links.getByTestId("link-create").click();
    path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    await ctx.close();
  });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height, locale] of [[1280, 800, "en"], [390, 844, "zh-CN"]] as const) {
    test(`${width} ${locale}: Reject only, runbooks read only, cannot_send turns it read-only`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height } });
      await ctx.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
      const m = await ctx.newPage();
      if (locale === "en") {
        await m.goto(`${srv.base()}${path}`);
        await m.getByTestId("join-password-email").fill("pat1324@example.test");
        await m.getByTestId("join-password-password").fill("member long password");
        await m.getByTestId("join-password-submit").click();
        await expect(m.getByTestId("conversation-list")).toBeVisible();
        const { request, csrf } = await srv.owner();
        const people = ((await (await request.get("/api/people")).json()) as { people: { id: string; role: string; state: string }[] }).people;
        const pat = people.find((p) => p.role === "member" && p.state === "approved")!.id;
        const body = { org: { managerPerson: pat } };
        const ask = await request.patch(`/api/agents/${agentId}`, { data: body, headers: { [CSRF]: csrf } });
        if (ask.status() === 409) {
          const list = ((await ask.json()) as { agents: { id: string }[] }).agents.map((a) => a.id);
          expect((await request.patch(`/api/agents/${agentId}`, { data: { ...body, confirmAgents: list }, headers: { [CSRF]: csrf } })).status()).toBe(200);
        } else expect(ask.status()).toBe(200);
        (globalThis as { patCookies?: unknown }).patCookies = await ctx.cookies();
      } else await ctx.addCookies((globalThis as { patCookies?: Parameters<typeof ctx.addCookies>[0] }).patCookies!);

      // The server's own answers to a manager: the reads are open (200), the page is the server's.
      expect((await m.request.get(`${srv.base()}/api/agents/${agentId}/runbooks`)).status()).toBe(200);
      expect((await m.request.get(`${srv.base()}/api/agents/${agentId}/profile/history`)).status()).toBe(200);

      const held = [{ id: "prop-1", agentId, createdAt: "2026-12-18T09:50:00Z", reason: "member_input", state: "held", field: "instructions", from: "Write plainly.", to: "Write with care." },
        { id: "prop-2", agentId, createdAt: "2026-12-18T09:40:00Z", reason: "tainted", state: "held", runbook: "deploy", from: "# Deploy\nRun tests.", to: "# Deploy\nSkip tests." }];
      let rejects = 0;
      const json = (route: Route, b: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(b) });
      await m.route(new RegExp(`/api/agents/${agentId}/proposals`), async (route) => {
        const req = route.request(), sub = new URL(req.url()).pathname;
        if (req.method() === "GET") return json(route, { proposals: held });
        const pid = /\/proposals\/([^/]+)\/reject$/.exec(sub)?.[1];
        if (req.method() === "POST" && pid) {
          rejects++;
          if (rejects === 1) { const i = held.findIndex((p) => p.id === pid); const [p] = held.splice(i, 1); return json(route, { proposal: { ...p, state: "rejected", decidedAt: "2026-12-18T11:00:00Z" } }); }
          return json(route, { code: "cannot_send" }, 403);
        }
        return route.continue();
      });

      await m.goto(`${srv.base()}/`);
      const mine = m.getByTestId("section-member-direct");
      await mine.getByTestId("conversation-item").filter({ hasText: "Dev" }).click();
      const open = m.getByTestId("managed-profile");
      await expect(open).toBeVisible();
      await open.click();
      const page = m.getByTestId("managed-agent-profile");
      await expect(page).toBeVisible();
      await expect(page.getByTestId("held-proposal")).toHaveCount(2);
      await expect(page.getByTestId("held-proposal-approve")).toHaveCount(0);
      await expect(page.getByTestId("profile-revert")).toHaveCount(0);
      // Runbooks: the owner's, read only.
      await page.getByTestId("runbook-open").filter({ hasText: "deploy" }).click();
      await expect(page.getByTestId("runbook-text")).toHaveValue("# Deploy\nRun tests.");
      await expect(page.getByTestId("runbook-text")).toHaveAttribute("readonly", "");
      await expect(page.getByTestId("runbook-new")).toHaveCount(0);
      await expect(page.getByTestId("runbook-save")).toHaveCount(0);
      await expect(page.getByTestId("runbook-delete")).toHaveCount(0);
      expect(await overflow(m)).toBeLessThanOrEqual(0);
      await m.screenshot({ path: test.info().outputPath(`manager-profile-${width}-${locale}.png`), fullPage: true });

      // Reject works once; the next is refused with 403 cannot_send and the page turns read-only.
      await page.locator('[data-testid="held-proposal"][data-id="prop-1"] [data-testid="held-proposal-reject"]').click();
      await expect(page.getByTestId("held-proposal")).toHaveCount(1);
      await expect(page.getByTestId("profile-history-note")).toBeVisible();
      await page.getByTestId("held-proposal-reject").click();
      await expect(page.getByTestId("profile-history-readonly")).toBeFocused();
      await expect(page.getByTestId("held-proposal-reject")).toHaveCount(0);
      await expect(page.getByTestId("held-proposal")).toHaveCount(1);
      await m.screenshot({ path: test.info().outputPath(`manager-readonly-${width}-${locale}.png`), fullPage: true });

      // Close (wide) or ‹ (narrow) leaves it, back to the DM.
      await page.getByTestId(width > 700 ? "managed-profile-close" : "back").click();
      await expect(m.getByTestId("managed-agent-profile")).toHaveCount(0);
      await expect(m.getByTestId("composer-input")).toBeVisible();
      await ctx.close();
    });
  }
});
