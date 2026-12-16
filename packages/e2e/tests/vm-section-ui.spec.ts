import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// GAPS "Docker VM size" (D75/D79): Settings → System → Docker VM at 1280 and 390. The e2e server runs on Linux, where
// features.vm is off and nothing can resize, so the page's session and VM routes are answered here with an Orcie Colima VM;
// this checks the page: the facts, the steppers and their caps, the confirm naming what else stops, the request it sends and
// following the restart until the new size is back. Nothing on the machine changes.
const status = (vm: { cpus: number; memGiB: number; diskGiB: number }, state: "ok" | "restarting" = "ok") => ({
  runtime: "colima", state, warnings: ["low_disk"], diskFreeGiB: 12.5,
  detail: {
    host: { cpus: 10, memGiB: 32 },
    vm: { ...vm, memUsedGiB: 3.2, diskUsedGiB: 41 },
    defaults: { cpus: 4, memGiB: 8, diskGiB: 100 },
    recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
    agentsCeiling: { cpus: 6, memGiB: 12 },
    alsoStops: [{ kind: "orcie-stack", name: "acceptance", count: 2 }, { kind: "container", name: "postgres-dev" }],
  },
});

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Docker VM in Settings at ${width}: size, confirm, restart`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    let size = { cpus: 4, memGiB: 8, diskGiB: 100 };
    let polls = 0;
    const sent: unknown[] = [];
    await page.route("**/api/session", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json() as { features?: object };
      await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), vm: true } } });
    });
    await page.route("**/api/system/vm", async (route) => {
      if (route.request().method() === "PUT") {
        const b = route.request().postDataJSON() as { cpus: number; memGiB: number; diskGiB: number; confirm: boolean };
        sent.push(b);
        size = { cpus: b.cpus, memGiB: b.memGiB, diskGiB: b.diskGiB };
        polls = 0;
        return route.fulfill({ status: 202, json: { restartAt: new Date().toISOString(), alsoStops: status(size).detail.alsoStops } });
      }
      polls++;
      // After a resize: "restarting" on the first poll, then back at the new size.
      return route.fulfill({ status: 200, json: status(size, sent.length > 0 && polls === 1 ? "restarting" : "ok") });
    });
    await page.goto("/settings/system");
    const sec = page.getByTestId("vm-section");
    await expect(sec.getByTestId("vm-facts")).toContainText("10 CPUs");
    await expect(sec.getByTestId("vm-cpus-value")).toHaveText("4");
    await expect(sec.getByTestId("vm-resize")).toBeDisabled(); // nothing changed yet
    await expect(sec.getByTestId("vm-disk-less")).toBeDisabled(); // the disk only grows
    for (let i = 0; i < 4; i++) await sec.getByTestId("vm-cpus-more").click();
    await expect(sec.getByTestId("vm-cpus-value")).toHaveText("8"); // capped at the recommended maximum
    await expect(sec.getByTestId("vm-cpus-more")).toBeDisabled();
    await sec.getByTestId("vm-mem-more").click();
    await sec.getByTestId("vm-disk-more").click();
    await sec.getByTestId("vm-resize").click();
    const confirm = sec.getByTestId("vm-confirm");
    await expect(confirm.getByTestId("vm-also-stops")).toContainText("acceptance");
    await expect(confirm.getByTestId("vm-also-stops")).toContainText("postgres-dev");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await confirm.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`vm-confirm-${width}.png`) });
    await expect(page.getByTestId("vm-resize-now")).toBeInViewport();
    await page.getByTestId("vm-resize-now").click();
    await expect(sec.getByTestId("vm-restarting")).toBeVisible();
    expect(sent).toEqual([{ cpus: 8, memGiB: 9, diskGiB: 101, confirm: true }]);
    await expect(sec.getByTestId("vm-note")).toContainText("restarted with its new size", { timeout: 20_000 });
    await expect(sec.getByTestId("vm-cpus-value")).toHaveText("8");
    await expect(sec.getByTestId("vm-resize")).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath(`vm-done-${width}.png`) });
  });
}
