import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #474 merged screens at phone width (390) in English and 简体中文, and at 1280 in 简体中文 (#190): the Providers account rows, the Resources account picker and
// the Hire form's account picker. Nothing is clipped or sticks out past its box or the screen, and in 简体中文 no English is
// left in the screen's own text (account labels, agent names and provider names are the owner's or the brand's, so they stay).
// The account routes are stubbed in the page (the server slice is separate). Author: automapal-orcie-fe-3.
const srv = ownServer("qa-p474-phone", { ORCIE_HR: "1" });
const FAKE_CLAUDE = `sk-ant-oat01-${"P".repeat(12)}phoneHire${"k".repeat(12)}`;
const LONG = "Quarterly-reporting-and-reconciliation-account-for-the-whole-finance-team";
const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32);
const accounts = [
  { id: A, providerId: "claude", label: "Default", signedIn: true, kind: "oauth", addedAt: "2026-12-01T00:00:00Z" },
  { id: B, providerId: "claude", label: LONG, signedIn: true, kind: "oauth", addedAt: "2026-12-02T00:00:00Z" },
  { id: C, providerId: "claude", label: "Old", signedIn: false, kind: "oauth", addedAt: "2026-12-03T00:00:00Z" },
];
const BRAND = /^(Claude|OpenAI|Gemini|DeepSeek|Codex|Orcie|Default|Old|Work|sonnet|opus|Sonnet|Opus|Haiku|CPU|Docker|Mac|Code|TypeScript|projects|site|echo|Phoebe|tmux)$/;

test.describe.configure({ mode: "serial" });
let cookies: Awaited<ReturnType<typeof srv.owner>>["cookies"];
let agent: { id: string; dmId: string };
const AGENT = "Phoebe";
test.beforeAll(async () => {
  await srv.setup();
  const o = await srv.owner(); cookies = o.cookies;
  expect((await o.request.put("/api/providers/claude", { data: { token: FAKE_CLAUDE }, headers: { [CSRF]: o.csrf } })).status()).toBe(204);
  expect((await o.request.put("/api/safety/host-agents", { data: { on: true }, headers: { [CSRF]: o.csrf } })).status()).toBe(200);
  fs.mkdirSync(path.join(srv.home(), "projects", "site"), { recursive: true });
  const seeded = await srv.control("POST", "/api/test/seed-agent", { name: AGENT, providerId: "claude", model: "sonnet" });
  expect(seeded.status).toBe(201);
  agent = JSON.parse(seeded.body);
});
test.afterAll(async () => { await srv.teardown(); });

async function stub(page: Page) {
  await page.route("**/api/providers/claude/accounts", (r) => r.request().method() === "GET" ? r.fulfill({ json: { accounts } }) : r.fallback());
  await page.route("**/api/agents", async (r) => {
    if (r.request().method() !== "GET") return r.fallback();
    const res = await r.fetch(); const body = await res.json() as { agents: { id: string; providerAccountId?: string }[] };
    for (const a of body.agents) if (a.id === agent.id) a.providerAccountId = A;
    await r.fulfill({ response: res, json: body });
  });
}

/** What sticks out of `root`: boxes past the screen's edges, and text cut off by its own box. */
async function audit(root: Locator) {
  return root.evaluate((el) => {
    const bad: string[] = [];
    const vw = document.documentElement.clientWidth;
    const name = (n: Element) => `${n.tagName.toLowerCase()}${n.getAttribute("data-testid") ? `[${n.getAttribute("data-testid")}]` : ""} "${(n.textContent ?? "").trim().slice(0, 30)}"`;
    for (const n of [el, ...Array.from(el.querySelectorAll("*"))]) {
      const r = n.getBoundingClientRect(); const cs = getComputedStyle(n);
      if (r.width === 0 || r.height === 0 || cs.visibility === "hidden") continue;
      if (n.tagName === "OPTION") continue;
      if (r.right > vw + 0.5 || r.left < -0.5) bad.push(`off-screen ${name(n)} ${Math.round(r.left)}..${Math.round(r.right)}`);
      const field = /^(INPUT|SELECT|TEXTAREA)$/.test(n.tagName);
      const clips = !field && (cs.overflowX !== "visible" || cs.textOverflow === "ellipsis");
      if (clips && n.scrollWidth > n.clientWidth + 1 && !/^(auto|scroll)$/.test(cs.overflowX)) bad.push(`clipped ${name(n)} ${n.scrollWidth}>${n.clientWidth}`);
      if (n.tagName !== "SELECT" && n.tagName !== "INPUT" && n.children.length === 0 && n.scrollWidth > n.clientWidth + 1 && cs.display !== "inline") bad.push(`text wider than its box ${name(n)}`);
      const p = n.parentElement;
      if (p && p !== document.body && n !== el && r.right > p.getBoundingClientRect().right + 1 && getComputedStyle(p).display !== "inline" && cs.position !== "absolute") bad.push(`past parent ${name(n)}`);
    }
    return bad;
  });
}
/** Words of 3+ letters in the screen's own text that are not a name or a brand (zh-CN only). */
async function english(root: Locator) {
  return root.evaluate((el, brand) => {
    const re = new RegExp(brand); const out = new Set<string>();
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = n.parentElement!; if (p.closest("[data-owner-text]")) continue;
      for (const m of (n.textContent ?? "").matchAll(/[A-Za-z][A-Za-z-]{2,}/g)) if (!re.test(m[0])) out.add(m[0]);
    }
    for (const n of Array.from(el.querySelectorAll("[placeholder],[aria-label],[title]"))) {
      for (const a of ["placeholder", "aria-label", "title"]) for (const m of (n.getAttribute(a) ?? "").matchAll(/[A-Za-z][A-Za-z-]{2,}/g)) if (!re.test(m[0])) out.add(`${a}:${m[0]}`);
    }
    return [...out];
  }, BRAND.source);
}

for (const [loc, w] of [["en", 390], ["zh-CN", 390], ["zh-CN", 1280]] as const) {
  test(`#474 screens fit at ${w} (${loc})`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.context().addCookies(cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await stub(page);
    const check = async (label: string, root: Locator, ownText: string[]) => {
      await page.screenshot({ path: test.info().outputPath(`${label}-${loc}-${w}.png`), fullPage: false });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label}: page scrolls sideways`).toBe(true);
      expect(await audit(root), `${label}: clipped or sticking out`).toEqual([]);
      if (loc === "zh-CN") {
        const left = (await english(root)).filter((w) => !ownText.some((t) => t.includes(w.replace(/^[a-z-]+:/, ""))));
        expect(left, `${label}: English left in zh-CN`).toEqual([]);
      }
    };

    // Providers: the account rows, then the rename form and the add form open.
    await page.goto(`${srv.base()}/settings/providers`);
    const panel = page.getByTestId("provider-accounts-claude");
    await expect(panel).toBeVisible();
    await check("providers-list", panel, [LONG]);
    await page.getByTestId(`account-rename-${B}`).click();
    await check("providers-rename", panel, [LONG]);
    await page.getByTestId(`account-rename-input-${B}`).press("Escape");
    await page.getByTestId(`account-signout-${B}`).click();
    await check("providers-signout", panel, [LONG]);
    await page.getByTestId("account-add-claude").click().catch(() => {});
    await check("providers-add", panel, [LONG]);

    // Resources: the account picker with the long label and the move note.
    await page.goto(`${srv.base()}/c/${agent.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    const pick = dlg.getByTestId("resources-account-pick");
    await expect(pick).toBeVisible();
    await pick.selectOption(B);
    await check("resources", dlg, [LONG, AGENT]);
    await page.keyboard.press("Escape");

    // Hire form (host): the account picker.
    await page.goto(`${srv.base()}/`);
    await page.getByTestId("hire-top").click();
    const form = page.getByTestId("hire-form");
    await form.getByTestId("hire-where-host").click();
    await expect(form.getByTestId("hire-account")).toBeVisible();
    await form.getByTestId("hire-account").selectOption(B);
    await check("hire", form, [LONG]);
  });
}
