import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #568 on the page: the Downloads section of the agent's browser panel. The browser sidecar needs Docker, so the browser and
// downloads routes are answered by the page's own network layer (as in browser-help-ui); this spec is about the screen:
// the file list as plain text, Clear behind a confirm, and the per-file cap accepting 1 to 10240 MB only.
const srv = ownServer("qa-downloads-ui");
const T0 = "2026-12-05T10:00:00.000Z";
const EVIL = "<img src=x onerror=alert(1)>.pdf";

async function fake(page: Page, agentId: string) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Array<{ id: string }> };
    await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (a.id === agentId ? { ...a, browserStatus: "running" } : a)) } });
  });
  const state = { files: [{ name: "report.pdf", size: 2_621_440, savedAt: T0 }, { name: EVIL, size: 900, savedAt: T0 }], maxMb: 100, clears: 0, caps: [] as number[] };
  await page.route(`**/api/agents/${agentId}/browser`, (route) => route.fulfill({ json: { agentId, running: true, active: true, holder: "agent", since: T0, helpPending: false, session: 1, host: "files.example", title: "Files" } }));
  await page.route(`**/api/agents/${agentId}/browser/live`, (route) => route.abort());
  await page.route(`**/api/agents/${agentId}/browser/screenshot*`, (route) => route.fulfill({ status: 404, body: "" }));
  await page.route(`**/api/agents/${agentId}/browser/downloads`, (route) => route.fulfill({ json: { files: state.files, maxMb: state.maxMb } }));
  await page.route(`**/api/agents/${agentId}/browser/downloads/clear`, (route) => { state.clears++; state.files = []; return route.fulfill({ json: { ok: true } }); });
  await page.route("**/api/browser/download-cap", (route) => {
    const n = (route.request().postDataJSON() as { maxMb: number }).maxMb;
    state.caps.push(n); state.maxMb = n;
    return route.fulfill({ json: { maxMb: n } });
  });
  return state;
}

test.describe("browser downloads (#568)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const locale of ["en", "zh-CN"] as const) {
    for (const [width, height] of [[1280, 800], [390, 844]] as const) {
      test(`list, Clear with confirm, and the cap (${locale}, ${width})`, async ({ page }) => {
        const { request, csrf, cookies } = await srv.owner();
        const a = await (await request.post("/api/agents", { data: { name: `Dl${Math.random().toString(36).slice(2, 7)}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
        for (const k of ["web", "browser"]) expect((await request.patch(`/api/agents/${a.id}`, { data: { [k]: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
        await page.context().addCookies(cookies);
        await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
        const st = await fake(page, a.id);
        await page.setViewportSize({ width, height });
        await page.goto(`${srv.base()}/c/${a.dmId}`);
        if (!(await page.getByTestId("browser-panel").isVisible())) await page.getByTestId("browser-open").click();
        const dl = page.getByTestId("downloads");
        await dl.scrollIntoViewIfNeeded();
        const en = locale === "en";

        // The list: names (a hostile one stays text), sizes, and the untrusted-turns line.
        const list = page.getByTestId("downloads-list");
        await expect(list.locator("li")).toHaveCount(2);
        await expect(list).toContainText("report.pdf");
        await expect(list).toContainText(EVIL);
        await expect(list.locator("img")).toHaveCount(0);
        await expect(list).toContainText("2.5 MB");
        await expect(list).toContainText("900 B");
        await expect(page.getByTestId("downloads-taint")).toContainText(a.name);
        if (en) await expect(page.getByTestId("downloads-taint")).toContainText("marked untrusted until you clear them");
        else await expect(page.getByTestId("downloads-taint")).toContainText("不可信");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.screenshot({ path: test.info().outputPath(`list-${locale}-${width}.png`) });

        // Cap: 1 and 10240 are taken; 0 and 1.5 are stopped by the field itself, and an empty one by the page's own message;
        // none of them makes a request. The upper bound is the server's (#633 limitMb, the browser disk): over it is bad_cap.
        // The floating view keeps the list and Clear but has no cap form; the cap lives in the expanded view.
        await expect(page.getByTestId("downloads-cap")).toHaveCount(0);
        await page.getByRole("button", { name: en ? "Expand the browser view" : "放大浏览器画面" }).click();
        await expect(page.getByTestId("downloads-cap")).toBeVisible();
        const cap = page.getByTestId("downloads-cap"), save = page.getByTestId("downloads-cap-save");
        await expect(cap).toHaveValue("100");
        if (!en || width !== 1280) {
          // #94: the 简体中文 and 390 variants check text and layout only; the full flow runs once, in English at 1280. [automapal-orcie-frontend]
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          await page.screenshot({ path: test.info().outputPath(`expanded-${locale}-${width}.png`) });
          return;
        }
        for (const bad of ["0", "1.5"]) {
          await cap.fill(bad);
          expect(await cap.evaluate((el) => (el as HTMLInputElement).validity.valid), `${bad} is refused`).toBe(false);
        }
        await cap.fill(""); await save.click();
        await expect(page.getByTestId("downloads-error")).toBeVisible();
        await page.waitForTimeout(200);
        expect(st.caps).toEqual([]);
        for (const ok of ["1", "10240"]) {
          await cap.fill(ok); await save.click();
          await expect(page.getByTestId("downloads-error")).toHaveCount(0);
          await expect.poll(() => st.caps.at(-1)).toBe(Number(ok));
          // The server's answer rewrites the field and re-enables Save; typing the next value before that would lose it.
          await expect(save).toBeEnabled();
          await expect(cap).toHaveValue(ok);
        }
        await expect(cap).toHaveValue("10240");

        // Clear: Cancel keeps everything; Delete clears, and the taint line gives way to "none".
        await page.getByTestId("downloads-clear").click();
        await expect(page.getByTestId("downloads-clear-now")).toBeVisible();
        await page.getByRole("button", { name: en ? "Cancel" : "取消" }).click();
        await expect(page.getByTestId("downloads-clear-now")).toHaveCount(0);
        await expect(list.locator("li")).toHaveCount(2);
        expect(st.clears).toBe(0);
        await page.getByTestId("downloads-clear").click();
        await page.getByTestId("downloads-clear-now").click();
        await expect(page.getByTestId("downloads-none")).toBeVisible();
        await expect(list).toHaveCount(0);
        await expect(page.getByTestId("downloads-taint")).toHaveCount(0);
        expect(st.clears).toBe(1);
        await page.screenshot({ path: test.info().outputPath(`cleared-${locale}-${width}.png`) });
      });
    }
  }
});
