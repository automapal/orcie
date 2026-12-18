import { chromium } from "/data/orcie/node_modules/playwright/index.mjs";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";
const [dist, out, tag, view] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const R = "/data/.cache/fe184/root";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const browser = await chromium.launch({ env: { ...process.env, LD_LIBRARY_PATH: `${R}/usr/lib/aarch64-linux-gnu:${R}/lib/aarch64-linux-gnu`, FONTCONFIG_FILE: "/data/.cache/fe184/fonts.conf" } });
const report = [];
for (const locale of ["en", "zh-CN"]) for (const scheme of ["light", "dark"]) for (const width of [1280, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
  await page.addInitScript((l) => { localStorage.setItem("orcie.locale", l); }, locale);
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url()); let f = join(dist, u.pathname);
    if (!existsSync(f) || u.pathname === "/") f = join(dist, "index.html");
    return route.fulfill({ status: 200, contentType: types[extname(f)] ?? "application/octet-stream", body: readFileSync(f) });
  });
  await page.goto(`http://org.test/?view=${view}`); await page.waitForTimeout(800);
  await page.getByTestId("org-chart").waitFor();
  const r = await page.evaluate(() => {
    const ragged = [...document.querySelectorAll(".org ul")].flatMap((ul) => {
      const w = [...ul.children].map((li) => li.querySelector(":scope > .onode-card, :scope > .onode-you")?.getBoundingClientRect().width).filter((x) => x !== undefined).map(Math.round);
      return w.length > 1 && Math.max(...w) - Math.min(...w) > 1 ? [w] : [];
    });
    const spill = [...document.querySelectorAll(".onode-card, .onode-you")].flatMap((c) => {
      const cr = c.getBoundingClientRect();
      return [...c.querySelectorAll("b, small, .onode-actions")].filter((e) => { const r = e.getBoundingClientRect(); return r.right > cr.right + 0.5 || r.left < cr.left - 0.5; }).map((e) => e.textContent);
    });
    const pageSpill = document.documentElement.scrollWidth > window.innerWidth;
    return { ragged, spill, pageSpill };
  });
  report.push(`${locale} ${scheme} ${width}: ragged=${JSON.stringify(r.ragged)} spill=${JSON.stringify(r.spill)} pageWider=${r.pageSpill}`);
  await page.screenshot({ path: join(out, `${tag}-${locale}-${scheme}-${width}.png`), fullPage: true });
  await page.close();
}
console.log(report.join("\n"));
await browser.close();
