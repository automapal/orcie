import { spawn, type ChildProcess } from "node:child_process";
import { RFB_ALLOWED_ENCODINGS } from "@orcie/contract";
import fs from "node:fs";
import path from "node:path";
import { expect, request as pwRequest, test, type Page } from "@playwright/test";
import { totp } from "../tests/own-server";

// B3b (lead's ruling on #64; QA's item 3): the owner's live view of a real browser sidecar showing a photo-like page, through
// the shipped page, CSP header, WebSocket and RfbClientFilter. noVNC draws JPEG and TightPNG rects as data: images, which the
// page's CSP (img-src 'self') blocks; -nojpeg on x11vnc and the filter on the server keep them from being sent at all. So: the
// picture arrives and keeps changing, and no securitypolicyviolation fires. A data: image added at the end must fire one, so a
// listener that stopped working can't pass for a clean run.
const ROOT = path.resolve(__dirname, "../../..");
type Csp = { __csp: string[] };

const carriesJpeg = (e: number) => e === 7 || e === 21 || e === -260 || (e >= -32 && e <= -23);
const encodingsSeen = (dataDir: string): number[][] => {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, "encodings.json"), "utf8")) as number[][]; } catch { return []; }
};

/** One server (live-server.mjs) on `sidecar`; `raw` is the harness-only negative probe. */
async function startLive(sidecar: string, raw: boolean) {
  const server: ChildProcess = spawn(process.execPath, ["--no-warnings", path.join(__dirname, "live-server.mjs"), sidecar, ...(raw ? ["raw"] : [])], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"], env: process.env });
  const line = await new Promise<string>((res, rej) => {
    let buf = "";
    server.stdout!.on("data", (d) => { buf += d; const nl = buf.indexOf("\n"); if (nl >= 0) res(buf.slice(0, nl)); });
    server.once("exit", (c) => rej(new Error(`live-server exited ${c}`)));
  });
  const { url, dataDir } = JSON.parse(line) as { url: string; dataDir: string };
  const stop = async () => {
    if (server.exitCode === null) { const gone = new Promise((r) => server.once("exit", r)); server.kill("SIGTERM"); await gone; }
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { base: url, dataDir, stop };
}

/** Signs the owner in with 2FA, gives an agent the browser, opens its live view and waits for Live. */
async function openLiveView(page: Page, base: string, dataDir: string) {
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
  await api.dispose();
  await page.addInitScript(() => {
    (window as unknown as Csp).__csp = [];
    document.addEventListener("securitypolicyviolation", (ev) => (window as unknown as Csp).__csp.push(`${ev.violatedDirective} ${ev.blockedURI.slice(0, 40)}`));
  });
  const consoleCsp: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy/i.test(m.text())) consoleCsp.push(m.text().slice(0, 200)); });
  await page.goto(`${base}/c/${agent.dmId}`);
  await page.getByTestId("browser-open").click();
  await expect(page.getByTestId("browser-panel")).toBeVisible();
  await expect(page.getByTestId("browser-mode")).toHaveText("Live", { timeout: 30_000 });
  const canvas = page.getByTestId("browser-live").locator("canvas").first();
  await expect(canvas).toBeVisible();
  // The picture: its spread of brightness (blank is 0) and a strip of pixels, to compare over time.
  const sample = () => canvas.evaluate((c: HTMLCanvasElement) => {
    const g = c.getContext("2d")!; const d = g.getImageData(0, 0, c.width, c.height).data;
    let sum = 0, sq = 0, n = 0;
    for (let p = 0; p < d.length; p += 4 * 97) { const v = d[p]! + d[p + 1]! + d[p + 2]!; sum += v; sq += v * v; n++; }
    const mean = sum / n; // `at`: 4000 pixels from the middle of the frame, inside the page (the top rows are Chromium's own tab strip, which never changes)
    const mid = 4 * c.width * Math.floor(c.height / 2);
    return { w: c.width, h: c.height, spread: Math.sqrt(sq / n - mean * mean), at: Array.from(d.slice(mid, mid + 4 * 4000)) };
  });
  const violations = () => page.evaluate(() => (window as unknown as Csp).__csp);
  return { sample, violations, consoleCsp };
}

test("live view of a photo-like page: frames arrive, the picture changes, no CSP violation", async ({ page }) => {
  const live = await startLive(process.env.ORCIE_LIVE_SIDECAR ?? "", false);
  try {
    const v = await openLiveView(page, live.base, live.dataDir);
    await expect.poll(async () => (await v.sample()).spread, { timeout: 30_000 }).toBeGreaterThan(20);
    const first = await v.sample();
    expect([first.w, first.h]).toEqual([1280, 800]);
    await page.waitForTimeout(20_000);
    const later = await v.sample();
    expect(later.spread).toBeGreaterThan(20);
    expect(later.at, "the live picture keeps changing").not.toEqual(first.at);
    await page.screenshot({ path: test.info().outputPath("live-photo-1280.png") });
    expect(await page.getByTestId("browser-mode").textContent()).toBe("Live"); // never fell back to screenshots
    expect(await v.violations(), "securitypolicyviolation events").toEqual([]);
    expect(v.consoleCsp, "CSP errors in the console").toEqual([]);
    // What x11vnc was allowed to use: every list that reached it is inside the contract's allow-list, with nothing that carries
    // JPEG (Tight 7, JPEG 21, TightPNG -260, quality levels -32..-23). An RFB server may only use encodings the client advertised.
    const lists = encodingsSeen(live.dataDir);
    expect(lists.length, "at least one SetEncodings reached the sidecar").toBeGreaterThan(0);
    for (const l of lists) {
      expect(l.filter((e) => !RFB_ALLOWED_ENCODINGS.includes(e)), JSON.stringify(l)).toEqual([]);
      expect(l.filter(carriesJpeg), JSON.stringify(l)).toEqual([]);
    }
    // The listener works: a data: image is blocked and reported.
    await page.evaluate(() => { const i = new Image(); i.src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BAAwAI/AL+XJ/PawAAAABJRU5ErkJggg=="; document.body.appendChild(i); });
    await expect.poll(async () => (await v.violations()).length).toBeGreaterThan(0);
  } finally { await live.stop(); }
});

// The negative probe (lead's ruling on #70): the same sidecar, with this harness's adapter putting the JPEG encodings back after
// the server's filter (x11vnc has no switch of its own against JPEG, #71). The page must see the violations the filter prevents,
// or the test above could pass without testing anything.
test("negative probe: with JPEG let through, the same view raises CSP violations", async ({ page }) => {
  const live = await startLive(process.env.ORCIE_LIVE_SIDECAR ?? "", true);
  try {
    const v = await openLiveView(page, live.base, live.dataDir);
    await expect.poll(async () => (await v.violations()).filter((x) => x.includes("img-src") && x.includes("data")).length, { timeout: 30_000 }).toBeGreaterThan(0);
    // And the probe really advertised them: the violations come from the encodings put back, not from something else.
    expect(encodingsSeen(live.dataDir).some((l) => [7, 21, -260].every((e) => l.includes(e)) && l.some(carriesJpeg))).toBe(true);
  } finally { await live.stop(); }
});
