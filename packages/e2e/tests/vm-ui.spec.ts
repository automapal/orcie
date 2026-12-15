import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D75/D79 on the page (Settings → Docker VM), at phone size. features.vm is on only on a Mac running Orcie's own Colima profile,
// which no CI machine has, so the session flag and /api/system/vm are answered here with bodies shaped like the server's
// (packages/server/src/adapters/http/server.ts, GET/PUT /api/system/vm). The server side has its own tests.
test.use({ viewport: { width: 390, height: 844 } });

const SIZE = { cpus: 4, memGiB: 8, diskGiB: 60 };
const status = (state: "ok" | "restarting") => ({
  runtime: "colima", state, warnings: [], diskFreeGiB: 41.5,
  detail: {
    host: { cpus: 10, memGiB: 32 },
    vm: { ...SIZE, memUsedGiB: 3.2, diskUsedGiB: 18.5 },
    defaults: SIZE, recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 1024 },
    agentsCeiling: { cpus: 2, memGiB: 4 },
    alsoStops: [{ kind: "orcie-stack", name: "acceptance", count: 3 }],
  },
});

async function openVm(page: Page, put: (body: unknown) => { status: number; body: unknown }): Promise<unknown[]> {
  const sent: unknown[] = [];
  let state: "ok" | "restarting" = "ok";
  await signInAsOwner(page.request);
  await page.route("**/api/session", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as { features?: Record<string, unknown> };
    await r.fulfill({ response: res, json: { ...body, features: { ...body.features, vm: true } } });
  });
  await page.route("**/api/system/vm", async (r) => {
    if (r.request().method() === "PUT") {
      const body = r.request().postDataJSON() as unknown;
      sent.push(body);
      const out = put(body);
      if (out.status === 202) state = "restarting";
      return r.fulfill({ status: out.status, json: out.body });
    }
    return r.fulfill({ json: status(state) });
  });
  await page.goto("/settings/system");
  await expect(page.getByTestId("vm-section")).toBeVisible();
  return sent;
}

const tall = async (page: Page, id: string) => expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("Docker VM at 390: sizes, 44 px steppers, confirm with what else stops, then restarting", async ({ page }) => {
  const sent = await openVm(page, () => ({ status: 202, body: { restartAt: new Date().toISOString(), alsoStops: [] } }));
  await expect(page.getByTestId("vm-facts")).toBeVisible();
  await expect(page.getByTestId("vm-cpus-value")).toHaveText("4");
  for (const id of ["vm-cpus-less", "vm-cpus-more", "vm-mem-less", "vm-mem-more", "vm-disk-more", "vm-resize"]) await tall(page, id);
  await noSideScroll(page);
  await page.screenshot({ path: test.info().outputPath("vm-390.png"), fullPage: true });

  await page.getByTestId("vm-cpus-more").click();
  await page.getByTestId("vm-mem-more").click();
  await page.getByTestId("vm-resize").click();
  await expect(page.getByTestId("vm-confirm")).toBeVisible();
  await expect(page.getByTestId("vm-also-stops")).toContainText("acceptance");
  for (const id of ["vm-resize-now", "vm-resize-cancel"]) await tall(page, id);
  await noSideScroll(page);
  await page.screenshot({ path: test.info().outputPath("vm-confirm-390.png"), fullPage: true });

  await page.getByTestId("vm-resize-now").click();
  await expect(page.getByTestId("vm-restarting")).toBeVisible();
  expect(sent).toEqual([{ cpus: 5, memGiB: 9, diskGiB: 60, confirm: true }]);
});

test("Docker VM at 390: a stray 2fa_required gets the page's own words, never a two-step prompt (D94)", async ({ page }) => {
  await openVm(page, () => ({ status: 403, body: { error: "server words", code: "2fa_required" } }));
  await page.getByTestId("vm-cpus-more").click();
  await page.getByTestId("vm-resize").click();
  await page.getByTestId("vm-resize-now").click();
  await expect(page.getByTestId("vm-note")).toBeVisible();
  await expect(page.getByTestId("vm-note")).not.toContainText("two-step");
  await expect(page.getByTestId("vm-note")).not.toContainText("server words");
  await noSideScroll(page);
});
