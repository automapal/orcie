import { expect, test } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// Adding an agent counts toward the hourly hire cap; move the test clock past the window afterwards, as agent-limits does.
test.afterAll(async () => {
  expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60_000 }))).status).toBe(200);
});

// X (spec 07.5): the owner adds an external agent from the sidebar, sees its token once, and the token works on the listener.
test("add an external agent: token shown once, works as a Bearer header on the listener, EXTERNAL tag, no Restart", async ({ page, context }) => {
  const csrf = (await signInAsOwner(page.request)).csrfToken;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  const name = `Ext${Math.random().toString(36).slice(2, 8)}`;
  await page.goto("/");
  await page.getByTestId("external-add").click();
  await page.getByTestId("external-name").fill(name);
  await page.getByTestId("external-submit").click();
  const token = (await page.getByTestId("external-token").textContent())!.trim();
  expect(token.length).toBeGreaterThanOrEqual(20);
  const hint = (await page.getByTestId("external-hint").textContent())!;
  expect(hint).toContain("Authorization: Bearer $ORCIE_TOKEN");
  expect(hint).not.toContain(token);
  // The screenshot masks the live token: CI keeps test output as an artifact.
  await page.screenshot({ path: test.info().outputPath("token.png"), mask: [page.getByTestId("external-token")] });
  // The token never lands in the URL or browser storage.
  expect(page.url()).not.toContain(token);
  expect(await page.evaluate((t) => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }), token)).not.toContain(token);
  await page.getByTestId("external-token-done").click();
  await expect(page.getByTestId("external-token")).toHaveCount(0);
  // The DM opens, with the tag and no Restart or Resources.
  await expect(page.locator(".chat-header").getByTestId("external-tag")).toBeVisible();
  await expect(page.getByTestId("conversation-status")).toContainText("Not connected yet");
  // At phone width the name shrinks before the tag (commander's review): the tag keeps its full width.
  await page.setViewportSize({ width: 390, height: 844 });
  const tag = page.locator(".chat-header").getByTestId("external-tag");
  expect(await tag.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("dm-phone.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId("header-restart")).toHaveCount(0);
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("menu-restart")).toHaveCount(0);
  await expect(page.getByTestId("menu-resources")).toHaveCount(0);
  await expect(page.getByTestId("external-token-rotate")).toBeVisible();
  // The deny list: start from what's stored, tick one agent, save, and the server has it.
  await page.getByTestId("external-deny-edit").click();
  const first = page.getByTestId("deny-dialog").getByTestId("external-deny-option").first();
  await expect(first).not.toBeChecked();
  const deniedId = (await first.getAttribute("data-id"))!;
  await first.click();
  await page.getByTestId("deny-save").click();
  await expect(page.getByTestId("deny-saved")).toBeVisible();
  await page.getByTestId("deny-close").click();
  // The token works on the listener as a header.
  const listener = (await (await page.request.get("/api/external")).json()).listener as { host: string; port: number } | null;
  expect(listener).not.toBeNull();
  {
    const me = await page.request.get(`http://${listener!.host}:${listener!.port}/x/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(me.status()).toBe(200);
    expect((await me.json()).name).toBe(name);
  }
  const self = ((await (await page.request.get("/api/agents")).json()).agents as Array<{ id: string; name: string }>).find((x) => x.name === name)!;
  expect((await (await page.request.get(`/api/agents/${self.id}/deny`)).json()).agentIds).toEqual([deniedId]);
  // Lay it off: its token stops at once, and the shared e2e database stays under the 40-agent total.
  const a = ((await (await page.request.get("/api/agents")).json()).agents as Array<{ id: string; name: string }>).find((x) => x.name === name)!;
  expect((await page.request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: name }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  {
    // The old token is refused; with no external agent left the listener may also have closed (731a935). Either way it can't connect.
    const after = await page.request.get(`http://${listener!.host}:${listener!.port}/x/v1/me`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status(), () => "closed");
    expect([401, "closed"]).toContain(after);
  }
});
