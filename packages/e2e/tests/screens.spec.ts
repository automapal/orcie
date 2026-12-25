import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// QA screen check: every owner screen at 1280 and 390 px. A screen fails on sideways scroll, cut-off text, tap targets under
// 44 px (phone only), console errors and basic a11y gaps (a control with no accessible name, an image with no alt, a field with
// no label). A screen that is known to fail one rule is listed in KNOWN with the rule, so it shows as an expected failure and
// turns red the day it is fixed (remove it from KNOWN then).

const SCREENS = ["/", "/settings", "/people", "/org", "/audit", "/reminders", "/tasks", "/needs", "/c/dm-echo"] as const;
const SIZES = [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }] as const;
type Rule = "scroll" | "clip" | "tap" | "console" | "a11y" | "nav";
// Known failures, "<path>@<width>": rules (none today). Remove an entry in the change that fixes it; the test fails until you do.
const KNOWN: Partial<Record<string, Rule[]>> = {};

// Screens are checked with the longest name an agent may have (40 characters, AGENT_NAME_PATTERN), so the result does not
// depend on which specs ran first. An external agent is the cheapest one to add; it is reused across runs on the same data.
const LONG_NAME = "Screen check agent with a long name abcd";
test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const agents = ((await (await request.get("/api/agents")).json()) as { agents: { name: string }[] }).agents;
  if (agents.some((a) => a.name === LONG_NAME)) return;
  const res = await request.post("/api/agents/external", { data: { name: LONG_NAME }, headers: { [CSRF]: s.csrfToken } });
  expect(res.status(), await res.text()).toBe(201);
});

interface Finding { rule: Rule; detail: string }

async function inspect(page: Page, phone: boolean): Promise<Finding[]> {
  return page.evaluate((phone) => {
    const out: { rule: "scroll" | "clip" | "tap" | "a11y" | "nav"; detail: string }[] = [];
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth > vw + 1) out.push({ rule: "scroll", detail: `page is ${document.documentElement.scrollWidth}px wide in ${vw}px` });
    const label = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""} "${(el.textContent ?? "").trim().slice(0, 30)}"`;
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      if (!shown(el) || el.children.length > 0 || !(el.textContent ?? "").trim()) continue;
      const s = getComputedStyle(el);
      if (s.textOverflow === "ellipsis") continue; // an intended ellipsis, not a cut
      if (s.clip === "rect(0px, 0px, 0px, 0px)") continue; // visually hidden text (.sr-only) is for screen readers, not a cut
      const clipsX = s.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1;
      const r = el.getBoundingClientRect();
      // Text inside a box that scrolls sideways (a code block's <pre>) is reached by scrolling that box, so it isn't off screen.
      let inScroller = false;
      // Only counts if the scroller's own box sits inside the viewport; a popover hanging off screen is still cut off.
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o !== "auto" && o !== "scroll") continue;
        const pr = p.getBoundingClientRect();
        if (pr.left >= -1 && pr.right <= vw + 1) { inScroller = true; break; }
      }
      const offScreen = (r.right > vw + 1 || r.left < -1) && s.position !== "fixed" && !inScroller;
      // Text wider than a box that doesn't clip it spills past the box's edge (the Tasks details link at 390 px, #24): the page
      // may not scroll and nothing is cut, yet the words run over the card's border. Inline boxes size to their text, so skip them.
      const spills = s.overflowX === "visible" && s.display !== "inline" && el.scrollWidth > el.clientWidth + 1;
      if (spills) out.push({ rule: "clip", detail: `${label(el)} text spills: scrollWidth ${el.scrollWidth} > ${el.clientWidth}` });
      if (clipsX || offScreen) out.push({ rule: "clip", detail: `${label(el)} ${clipsX ? `scrollWidth ${el.scrollWidth} > ${el.clientWidth}` : `spans ${Math.round(r.left)}..${Math.round(r.right)}px`}` });
    }
    const controls = Array.from(document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=link]")).filter(shown);
    // Inside a scrolling box, a control pushed past the box's left or right edge is cut off even if the page is not.
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ps = getComputedStyle(p);
        if (ps.overflowX === "visible") continue;
        const pr = p.getBoundingClientRect();
        if (r.left < pr.left - 1 || r.right > pr.right + 1) out.push({ rule: "clip", detail: `${label(el)} spans ${Math.round(r.left)}..${Math.round(r.right)} in a box ${Math.round(pr.left)}..${Math.round(pr.right)}` });
        break;
      }
    }
    // On a phone every screen but home needs a visible way back (the sidebar is hidden there).
    if (phone && location.pathname !== "/" && !Array.from(document.querySelectorAll("[data-testid=back]")).some(shown)) out.push({ rule: "nav", detail: "no visible back button on a phone" });
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (phone && (r.width < 44 || r.height < 44) && !(el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") && el.closest("label"))) {
        // A control inside a label that is itself 44 px tall counts as the label's size.
        const lab = el.closest("label")?.getBoundingClientRect();
        if (!lab || lab.width < 44 || lab.height < 44) out.push({ rule: "tap", detail: `${label(el)} ${Math.round(r.width)}x${Math.round(r.height)}` });
      }
      const name = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? (el.getAttribute("aria-labelledby") ? "x" : "");
      const text = (el.textContent ?? "").trim();
      const field = el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
      const fieldNamed = field && ((el as HTMLInputElement).labels?.length || el.getAttribute("placeholder"));
      if (!name && !text && !fieldNamed && !el.querySelector("img[alt]:not([alt=''])")) out.push({ rule: "a11y", detail: `${label(el)} has no accessible name` });
    }
    for (const img of Array.from(document.querySelectorAll("img")).filter(shown)) if (!img.hasAttribute("alt")) out.push({ rule: "a11y", detail: `img ${img.src.slice(-40)} has no alt` });
    return out;
  }, phone);
}

for (const size of SIZES) {
  for (const path of SCREENS) {
    test(`screen ${path} at ${size.width} px`, async ({ page }) => {
      const known = KNOWN[`${path}@${size.width}`] ?? [];
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.setViewportSize({ width: size.width, height: size.height });
      await signInAsOwner(page.request);
      await page.goto(path);
      await expect(page.locator("#root > *").first()).toBeVisible();
      // Not "networkidle": Settings polls. Give the page's own start-up calls time to land.
      await page.waitForLoadState("load");
      if (path.startsWith("/c/")) await expect(page.getByTestId("message-list")).toBeVisible();
      await page.waitForTimeout(1000);
      // One inspect() raced the page's late renders under load (the echo DM at both widths): the layout is read until it
      // holds, for up to 15 s. Console errors only grow, so a retry never hides one [automapal-orcie-be-3].
      let findings: Finding[] = [];
      try {
        await expect(async () => {
          findings = [...(await inspect(page, size.width < 500)), ...errors.map((e) => ({ rule: "console" as const, detail: e }))];
          const failing = [...new Set(findings.map((f) => f.rule))];
          expect(failing.filter((r) => !known.includes(r)), "rules failing that are not in KNOWN").toEqual([]);
          expect(known.filter((r) => !failing.includes(r)), "rules in KNOWN that now pass; remove them").toEqual([]);
        }).toPass({ timeout: 15_000 });
      } finally {
        await page.screenshot({ path: test.info().outputPath(`${path.replace(/\W+/g, "_") || "home"}-${size.width}.png`), fullPage: true });
        await test.info().attach("findings", { body: JSON.stringify(findings, null, 2), contentType: "application/json" });
        console.log(`${path}@${size.width}: ${findings.length ? findings.map((f) => `[${f.rule}] ${f.detail}`).join("\n  ") : "clean"}`);
      }
    });
  }
}

// inspect() itself: text spilling out of a box that doesn't clip it is a "clip" finding; the same text wrapping is clean.
test("inspect() reports text that spills out of its box", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = "https://example.org/" + "a".repeat(80);
  await page.setContent(`<div style="width:200px;border:1px solid"><p id="t">${long}</p></div>`);
  expect((await inspect(page, false)).filter((f) => f.rule === "clip").map((f) => f.detail)).toEqual([expect.stringContaining("text spills")]);
  await page.setContent(`<div style="width:200px;border:1px solid"><p style="overflow-wrap:anywhere">${long}</p></div>`);
  expect((await inspect(page, false)).filter((f) => f.rule === "clip")).toEqual([]);
});

// A long line inside a sideways-scrolling box (a code block) is not clipped; the same line with no scroller is.
test("inspect() lets text run long inside a scrolling box", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const code = "x".repeat(120);
  await page.setContent(`<pre style="width:200px;overflow-x:auto;margin:0"><code>${code}</code></pre>`);
  expect((await inspect(page, false)).filter((f) => f.rule === "clip")).toEqual([]);
  await page.setContent(`<div style="width:200px;overflow:hidden;margin-left:300px"><p>${code}</p></div>`);
  expect((await inspect(page, false)).filter((f) => f.rule === "clip").length).toBeGreaterThan(0);
  // A scroller that itself sits past the viewport edge is still a clip.
  await page.setContent(`<pre style="position:absolute;left:300px;width:200px;overflow-x:auto;margin:0"><code>${code}</code></pre>`);
  expect((await inspect(page, false)).filter((f) => f.rule === "clip").length).toBeGreaterThan(0);
});

// A route that is on but fails must still be seen: forced 500s reach the console (the browser's own line), not swallowed.
test("a forced 500 on a served route still reaches the console", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await signInAsOwner(page.request);
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...body, features: { requests: true, files: false } } });
  });
  await page.route("**/api/requests**", (route) => route.fulfill({ status: 500, json: { error: "forced" } }));
  await page.goto("/");
  await expect(page.getByTestId("open-needs")).toBeVisible();
  await expect.poll(() => errors.some((e) => /500/.test(e))).toBe(true);
  await page.getByTestId("open-needs").click();
  await expect(page.getByTestId("needs-error")).toBeVisible();
  await expect(page.getByTestId("needs-error")).not.toHaveText("This server can't show requests yet.");
});

// inspect() does not call visually hidden text (a screen-reader-only heading) a clip.
test("inspect() skips visually hidden text", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(`<h1 style="position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0">Home heading</h1>`);
  expect((await inspect(page, true)).filter((f) => f.rule === "clip")).toEqual([]);
});
