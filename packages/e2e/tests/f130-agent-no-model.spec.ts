import { expect, test, type Page } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #130: an agent whose /api/agents row has no model, role, team or profile at all (an old or partial row) must still open its DM:
// the header and the agent menu render and neither the too-busy nor the load-failed page shows. Stubbed on the list, so the
// null guards in the header and menu are what is under test (status is forced to idle so the header reaches its model line). Author: automapal-orcie-frontend.
const strip = (a: Record<string, unknown>): Record<string, unknown> => { const { model: _m, role: _r, team: _t, profile: _p, size: _s, ...rest } = a; return { ...rest, status: "idle" }; };

for (const w of [1280, 390]) {
  test(`DM of an agent with no model/role/team opens: ${w}`, async ({ page }: { page: Page }) => {
    await signInAsOwner(page.request);
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name: `NoModel${w}`, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const { id } = (await seeded.json()) as { id: string };
    const real = (await (await page.request.get("/api/agents")).json()) as { agents: Record<string, unknown>[] };
    const dmId = real.agents.find((a) => a.id === id)!.dmId as string;
    expect(dmId).toBeTruthy();
    const stubbed = { ...real, agents: real.agents.map((a) => (a.id === id ? strip(a) : a)) };
    expect("model" in (stubbed.agents.find((a) => a.id === id) as object)).toBe(false);
    await page.route(/\/api\/agents(\?.*)?$/, (r) => (r.request().method() === "GET" ? r.fulfill({ json: stubbed }) : r.fallback()));
    await page.route(new RegExp(`/api/agents/${id}(\\?.*)?$`), (r) => (r.request().method() === "GET" ? r.fulfill({ json: strip((stubbed.agents.find((a) => a.id === id)) as Record<string, unknown>) }) : r.fallback()));
    // the e2e server has no Claude login, which would show the signed-out line and skip the model line under test
    const prov = (await (await page.request.get("/api/providers")).json()) as { providers: Record<string, unknown>[] };
    await page.route(/\/api\/providers(\?.*)?$/, (r) => (r.request().method() === "GET" ? r.fulfill({ json: { ...prov, providers: prov.providers.map((x) => ({ ...x, signedIn: true })) } }) : r.fallback()));
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto(`/c/${dmId}`);
    await expect(page.locator(".chat-header")).toBeVisible();
    await expect(page.locator(".chat-header")).toContainText(`NoModel${w}`);
    await expect(page.getByTestId("agent-menu")).toBeVisible();
    await page.getByTestId("agent-menu").click();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    await expect(page.getByTestId("too-many-requests")).toHaveCount(0);
    await expect(page.getByTestId("load-failed")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
