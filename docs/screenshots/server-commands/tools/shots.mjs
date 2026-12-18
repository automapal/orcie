// [automapal-orcie-frontend] The sign-in page's commands, server-commands rule. Usage: node shots.mjs <apps/web/dist> <outdir>
import { chromium } from "playwright";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";
const [dist, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".ico": "image/x-icon" };
const browser = await chromium.launch({ env: { ...process.env, LD_LIBRARY_PATH: '' + (process.env.LIBROOT ?? '') + '/usr/lib/aarch64-linux-gnu:' + (process.env.LIBROOT ?? '') + '/lib/aarch64-linux-gnu', FONTCONFIG_FILE: '' + (process.env.FONTCONFIG_FILE ?? '') + '' } });
const cases = { "signed-out": [{ google: false }, "http://127.0.0.1:7822/", "signin-alt-server"], "lan-link": [{ google: false, lan: true }, "http://192.168.1.20:7822/", "signin-lan-card"], "https-cloud": [{ google: true, lan: true }, "https://alpha.lan.orcie.automapal.com:7822/", "google-signin"] };
for (const [name, [methods, at, ready]] of Object.entries(cases)) for (const locale of ["en", "zh-CN"]) for (const scheme of ["light", "dark"]) for (const width of [1280, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme: scheme });
  await page.addInitScript((l) => { localStorage.setItem("orcie.locale", l); }, locale);
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/api/auth/methods") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(methods) });
    if (u.pathname.startsWith("/api/")) return route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"signed_out"}' });
    let f = join(dist, decodeURIComponent(u.pathname));
    if (!existsSync(f) || u.pathname === "/") f = join(dist, "index.html");
    return route.fulfill({ status: 200, contentType: types[extname(f)] ?? "application/octet-stream", body: readFileSync(f) });
  });
  await page.goto(at);
  await page.getByTestId(ready).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `cmds-${name}-${locale}-${scheme}-${width}.png`), fullPage: true });
  await page.close();
}
await browser.close();
