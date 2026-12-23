import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #642 design §4: Settings → Connectors on route mocks of #709's GET /api/local/mcp and PUT /api/agents/:id/mcp-connectors shapes.
// Every container agent the server lists uses "gh"; "idle" is used by none. Remove from all asks, then PUTs each pick without it.
// At 1280 and 390, no sideways scroll. Author: automapal-orcie-fe-2.
const conn = (name: string, tools: number) => ({ name, host: `${name}.example.com`, headers: {}, tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}` })), refreshedAt: "2026-12-01T00:00:00.000Z" });

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Settings → Connectors lists users and removes from all at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    const picks = new Map<string, { server: string; tools: string[] }[]>();
    const puts: { id: string; body: unknown }[] = [];
    await page.route("**/api/local/mcp*", (route) => {
      const id = new URL(route.request().url()).searchParams.get("agentId");
      if (id === null) return route.fulfill({ json: { servers: [], connectors: [conn("gh", 3), conn("idle", 0)] } });
      if (!picks.has(id)) picks.set(id, [{ server: "gh", tools: [] }]);
      return route.fulfill({ json: { servers: [], connectors: [], picked: picks.get(id) } });
    });
    await page.route("**/api/agents/*/mcp-connectors", async (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3] ?? "");
      const body = route.request().postDataJSON() as { connectors: { server: string; tools: string[] }[] };
      puts.push({ id, body }); picks.set(id, body.connectors);
      await route.fulfill({ json: { connectors: body.connectors } });
    });
    await page.goto("/settings/connectors");
    const gh = page.getByTestId("connector-gh");
    await expect(gh).toContainText("gh.example.com");
    await expect(gh).toContainText("3 tools");
    await expect(page.getByTestId("connector-users-gh")).toContainText("Used by ");
    await expect(page.getByTestId("connector-users-idle")).toHaveText("No agent uses it.");
    await expect(page.getByTestId("connector-remove-idle")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`p642-connectors-${w}.png`), fullPage: true });

    const users = picks.size;
    expect(users).toBeGreaterThan(0);
    await page.getByTestId("connector-remove-gh").click();
    await expect(gh.getByRole("note")).toContainText("Remove gh from");
    expect(puts).toHaveLength(0);
    await page.getByTestId("connector-remove-yes-gh").click();
    await expect(page.getByTestId("connectors-note")).toContainText("Removed gh from");
    await expect(page.getByTestId("connector-users-gh")).toHaveText("No agent uses it.");
    expect(puts).toHaveLength(users);
    for (const p of puts) expect(p.body).toEqual({ connectors: [] });
  });
}
