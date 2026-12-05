import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, request as pwRequest, test } from "@playwright/test";
import { totp } from "../tests/own-server";

// B3b (lead's ruling on #64; QA's item 3): the owner's live view of a real browser sidecar showing a photo-like page, through
// the shipped page, CSP header, WebSocket and RfbClientFilter. noVNC draws JPEG and TightPNG rects as data: images, which the
// page's CSP (img-src 'self') blocks; -nojpeg on x11vnc and the filter on the server keep them from being sent at all. So: the
// picture arrives and keeps changing, and no securitypolicyviolation fires. A data: image added at the end must fire one, so a
// listener that stopped working can't pass for a clean run.
const ROOT = path.resolve(__dirname, "../../..");
let server: ChildProcess | undefined;
let base = "", dataDir = "";

test.beforeAll(async () => {
  server = spawn(process.execPath, ["--no-warnings", path.join(__dirname, "live-server.mjs")], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"], env: process.env });
  const line = await new Promise<string>((res, rej) => {
    let buf = "";
    server!.stdout!.on("data", (d) => { buf += d; const nl = buf.indexOf("\n"); if (nl >= 0) res(buf.slice(0, nl)); });
    server!.once("exit", (c) => rej(new Error(`live-server exited ${c}`)));
  });
  ({ url: base, dataDir } = JSON.parse(line) as { url: string; dataDir: string });
});
test.afterAll(async () => {
  if (server && server.exitCode === null) { const gone = new Promise((r) => server!.once("exit", r)); server.kill("SIGTERM"); await gone; }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("live view of a photo-like page: frames arrive, the picture changes, no CSP violation", async ({ page }) => {
  const token = fs.readFileSync(path.join(dataDir, "service-token"), "utf8").trim();
  const api = await pwRequest.newContext({ baseURL: base });
  expect((await api.post("/api/test/login", { data: { as: "owner" }, headers: { authorization: `Bearer ${token}` } })).status()).toBe(200);
  const csrf = async () => ((await (await api.get("/api/session")).json()) as { csrfToken: string }).csrfToken;
  const h = async () => ({ "x-csrf-token": await csrf() });
  const e = await api.post("/api/2fa/enroll", { data: {}, headers: await h() });
  expect(e.status(), await e.text()).toBe(200);
  const secret = ((await e.json()) as { secret: string }).secret;
  expect((await api.post("/api/2fa/confirm", { data: { code: totp(secret, Date.now()) }, headers: await h() })).status()).toBeLessThan(300);
  expect(((await (await api.get("/api/session")).json()) as { features: { browser: boolean } }).features.browser).toBe(true);
  const hired = await api.post("/api/agents", { data: { name: "Lens", providerId: "fake", web: true }, headers: await h() });
  expect(hired.status(), await hired.text()).toBe(201);
  const agent = (await hired.json()) as { id: string; dmId: string };
  expect((await api.patch(`/api/agents/${agent.id}`, { data: { browser: true }, headers: await h() })).status()).toBe(200);
  const state = await api.get(`/api/agents/${agent.id}/browser`);
  expect(state.status(), await state.text()).toBe(200);
  expect(((await state.json()) as { running: boolean }).running).toBe(true);

  await page.context().addCookies((await api.storageState()).cookies);
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (ev) => (window as unknown as { __csp: string[] }).__csp.push(`${ev.violatedDirective} ${ev.blockedURI.slice(0, 40)}`));
  });
  const consoleCsp: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy/i.test(m.text())) consoleCsp.push(m.text().slice(0, 200)); });
  await page.goto(`${base}/c/${agent.dmId}`);
  await page.getByTestId("browser-open").click();
  await expect(page.getByTestId("browser-panel")).toBeVisible();
  await expect(page.getByTestId("browser-mode")).toHaveText("Live", { timeout: 30_000 });
  const canvas = page.getByTestId("browser-live").locator("canvas").first();
  await expect(canvas).toBeVisible();
  // The picture: not blank, and different a few seconds later (the page redraws every 400 ms).
  const sample = () => canvas.evaluate((c: HTMLCanvasElement) => {
    const g = c.getContext("2d")!; const d = g.getImageData(0, 0, c.width, c.height).data;
    let sum = 0, sq = 0, n = 0;
    for (let p = 0; p < d.length; p += 4 * 97) { const v = d[p]! + d[p + 1]! + d[p + 2]!; sum += v; sq += v * v; n++; }
    const mean = sum / n; return { w: c.width, h: c.height, mean, spread: Math.sqrt(sq / n - mean * mean), at: Array.from(d.slice(0, 4 * 4000)) };
  });
  await expect.poll(async () => (await sample()).spread, { timeout: 30_000 }).toBeGreaterThan(20);
  const first = await sample();
  expect([first.w, first.h]).toEqual([1280, 800]);
  await page.waitForTimeout(20_000);
  const later = await sample();
  expect(later.spread).toBeGreaterThan(20);
  expect(later.at, "the live picture keeps changing").not.toEqual(first.at);
  await page.screenshot({ path: test.info().outputPath("live-photo-1280.png") });
  expect(await page.getByTestId("browser-mode").textContent()).toBe("Live"); // never fell back to screenshots
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp), "securitypolicyviolation events").toEqual([]);
  expect(consoleCsp, "CSP errors in the console").toEqual([]);
  // The listener works: a data: image is blocked and reported.
  await page.evaluate(() => { const i = new Image(); i.src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BAAwAI/AL+XJ/PawAAAABJRU5ErkJggg=="; document.body.appendChild(i); });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp.length)).toBeGreaterThan(0);
  await api.dispose();
});
