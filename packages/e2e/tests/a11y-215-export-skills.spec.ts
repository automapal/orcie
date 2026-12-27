// #215 [automapal-orcie-frontend]: Settings → Export / Import and Settings → Skills at 1280 and 390, en and zh-CN, keyboard
// only. After every action, Escape included, focus lands on a named control (never the page), a refusal is read on the
// control focus went back to, nothing scrolls sideways, and axe (ORCIE_AXE → axe.min.js) finds nothing. Routes are mocked
// as in a11y-183 (export/import) and p642 (skills), plus one failed start, delete and apply each.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import type { SkillView } from "@orcie/contract";
import { ownServer } from "./own-server";
import { signInAsOwner } from "./helpers";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? `${e.tagName}:${e.textContent?.trim().slice(0, 20)}`; });
async function check(page: Page, label: string, focus?: string | RegExp) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toMatch(typeof focus === "string" ? new RegExp(`^${focus}$`) : focus);
  else expect(await focusedId(page), `${label}: focus fell to the page`).not.toBe("BODY");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
const describedBy = (page: Page, id: string) => page.getByTestId(id).evaluate((e) => (e.getAttribute("aria-describedby") ?? "").split(" ").map((x) => document.getElementById(x)?.dataset.testid ?? x));
const PASS = "correct horse battery staple";
const srv = ownServer("a11y-215");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const long = "Reviews a pull request end to end: reads the diff, runs the tests, checks the docs and the changelog, and writes one comment per finding with a suggested fix and a link to the line it is about.";
const skills: readonly SkillView[] = [
  { name: "review-pr", source: { kind: "user" }, description: long, files: 3, bytes: 5120 },
  { name: "deploy", source: { kind: "plugin", plugin: "ops-tools" }, description: "Ships it", files: 1, bytes: 900 },
  { name: "huge", source: { kind: "user" }, description: "", files: 900, bytes: 90_000_000, refused: "too big", refusedCode: "too_large" },
];
const servers = [
  { name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } },
  { name: "files", transport: "stdio", command: "npx", args: ["-y", "@example/files-mcp-server-with-a-long-name"], envNames: ["ROOT_DIR"], headerNames: [], source: { kind: "user" } },
];
const conn = { name: "linear", host: "mcp.linear.app", headers: {}, tools: [{ name: "search", description: "" }], refreshedAt: new Date().toISOString() };

async function mock(page: Page, skillsFail: () => boolean = () => false) {
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  // Only echo has picks: the test server also has agents other specs hired.
  const isEcho = (r: Route) => new URL(r.request().url()).searchParams.get("agentId") === "echo";
  await page.route(/\/api\/local\/skills(\?|$)/, (r) => skillsFail() ? r.fulfill({ status: 500, json: { error: "boom" } }) : r.fulfill({ json: { skills, picked: isEcho(r) ? ["review-pr"] : [], folders: [] } }));
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: {
    servers, connectors: [conn],
    ...(new URL(r.request().url()).searchParams.get("agentId") ? { picked: isEcho(r) ? [{ server: "linear", tools: ["search"] }] : [] } : {}),
  } }));
}


for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`export and import by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(150_000);
  const tag = `${lang} ${width}`;
  const { request, csrf, cookies } = await srv.owner();
  await request.post("/api/agents", { data: { name: `Juno${lang}${width}`, providerId: "fake" }, headers: { "x-csrf-token": csrf } });
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  const ready = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 5_300_000, sha256: "3f".repeat(32), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  let starts = 0, deletes = 0, applies = 0;
  await page.route("**/api/exports", (r: Route) => r.request().method() === "GET" ? r.fulfill({ json: { exports: [] } })
    : ++starts === 1 ? r.fulfill({ status: 500, json: { error: "boom" } }) : r.fulfill({ status: 202, json: ready }));
  await page.route("**/api/exports/ex1", (r: Route) => r.request().method() === "DELETE" ? (++deletes === 1 ? r.fulfill({ status: 500, json: { error: "boom" } }) : r.fulfill({ status: 204 })) : r.fulfill({ json: ready }));
  await page.route("**/api/imports", (r: Route) => r.fulfill({ json: { id: "im1" } }));
  await page.route("**/api/imports/im1/preview", (r: Route) => (r.request().postDataJSON() as { passphrase: string }).passphrase !== PASS ? r.fulfill({ status: 400, json: { code: "wrong_passphrase_or_damaged" } }) : r.fulfill({ json: {
    id: "im1", agents: [{ name: "Juno", newName: "Juno 2", conversations: 3, messages: 41, notes: 6, dataBytes: 12_000_000, browser: true, raised: { sudo: true, web: true, browser: true, diskGb: 40, vaultGrants: 2 } }],
    rooms: [{ title: "Launch", agents: 2, linked: true }], vaultEntries: 2, people: 0, schedules: 3, warnings: ["browser_signins", "vault", "names_changed"] } }));
  await page.route("**/api/imports/im1/apply", (r: Route) => ++applies === 1 ? r.fulfill({ status: 500, json: { error: "boom" } }) : r.fulfill({ json: { agents: [], rooms: 1, messages: 46, vaultEntries: 2, schedulesPaused: 3 } }));
  await page.route("**/api/imports/im1", (r: Route) => r.fulfill({ status: 204 }));
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/export`);
  await expect(page.getByTestId("export-section")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const k = async (id: string, key = "Enter") => { await page.getByTestId(id).first().focus(); await page.keyboard.press(key); };
  await check(page, `${tag} section`, "settings-title");
  expect(await page.getByTestId("export-section").evaluate((s) => document.getElementById(s.getAttribute("aria-labelledby") ?? "")?.tagName)).toBe("H2");
  // Export: Escape is Cancel
  await k("export-open"); await check(page, `${tag} export open`, "export-heading");
  await page.getByTestId("export-pass").fill(PASS); await page.keyboard.press("Escape");
  await check(page, `${tag} export escape`, "export-open");
  await k("export-open"); await expect(page.getByTestId("export-pass")).toHaveValue("");
  await k("export-cancel"); await check(page, `${tag} export cancel`, "export-open");
  // A failed start is read on the passphrase box
  await k("export-open"); await k("export-agent", " ");
  await page.getByTestId("export-pass").fill(PASS); await page.getByTestId("export-pass-again").fill(PASS);
  await k("export-start"); await expect(page.getByTestId("export-error")).toBeVisible();
  await check(page, `${tag} start refused`, "export-pass");
  expect(await describedBy(page, "export-pass")).toContain("export-error");
  await page.getByTestId("export-pass").fill(PASS); await page.getByTestId("export-pass-again").fill(PASS);
  await k("export-start"); await expect(page.getByTestId("export-ready")).toBeVisible({ timeout: 10_000 }); await check(page, `${tag} ready`, /^export-(heading|download)$/);
  await expect(page.getByTestId("export-error")).toHaveCount(0);
  expect(await describedBy(page, "export-sha-copy")).toEqual(["export-sha"]);
  // The retire list: Escape inside it closes it onto its toggle
  await k("export-retire"); await expect(page.getByTestId("export-retire")).toHaveAttribute("aria-expanded", "true"); await check(page, `${tag} retire`, "export-retire");
  await page.getByTestId("export-retire-list").getByRole("link").first().focus(); await page.keyboard.press("Escape");
  await check(page, `${tag} retire escape`, "export-retire");
  await expect(page.getByTestId("export-retire-list")).toHaveCount(0);
  // A failed delete is read on Delete; the retry leaves no stale line
  await k("export-delete"); await expect(page.getByTestId("export-error")).toBeVisible(); await check(page, `${tag} delete refused`, "export-delete");
  expect(await describedBy(page, "export-delete")).toEqual(["export-error"]);
  await k("export-delete"); await check(page, `${tag} deleted`, "export-heading");
  await expect(page.getByTestId("export-error")).toHaveCount(0);
  await page.keyboard.press("Escape"); await check(page, `${tag} export escape after delete`, "export-open");
  // Import: Escape before the upload, at the passphrase, and once done
  const pick = async () => { await page.getByTestId("import-file").focus(); await page.getByTestId("import-file").setInputFiles({ name: "x.orcie", mimeType: "application/octet-stream", buffer: Buffer.from("x") }); await expect(page.getByTestId("import-pass")).toBeVisible(); };
  await k("import-open"); await check(page, `${tag} import open`, "import-heading");
  await page.getByTestId("import-file").focus(); await page.keyboard.press("Escape"); await check(page, `${tag} import escape (pick)`, "import-open");
  await k("import-open"); await pick(); await check(page, `${tag} import pass`, "import-pass");
  await page.keyboard.press("Escape"); await check(page, `${tag} import escape (pass)`, "import-open");
  await k("import-open"); await pick();
  await page.getByTestId("import-pass").fill("wrong"); await k("import-open-preview"); await expect(page.getByTestId("import-error")).toBeVisible();
  await check(page, `${tag} wrong pass`, "import-pass");
  expect(await describedBy(page, "import-pass")).toEqual(["import-error"]);
  await expect(page.getByTestId("import-pass")).toHaveAttribute("aria-invalid", "true");
  await page.getByTestId("import-pass").fill(PASS); await k("import-open-preview"); await expect(page.getByTestId("import-preview")).toBeVisible(); await check(page, `${tag} preview`, "import-preview-lead");
  await k("import-apply"); await expect(page.getByTestId("import-error")).toBeVisible(); await check(page, `${tag} apply refused`, "import-apply");
  expect(await describedBy(page, "import-apply")).toEqual(["import-error"]);
  await k("import-apply"); await expect(page.getByTestId("import-done")).toBeVisible(); await check(page, `${tag} done`, "import-done-lead");
  await page.keyboard.press("Escape"); await check(page, `${tag} import escape (done)`, "import-open");
  await k("import-open"); await pick(); await k("import-cancel"); await check(page, `${tag} import cancel`, "import-open");
});

for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`Settings → Skills by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  const tag = `${lang} ${width} skills`;
  await signInAsOwner(page.request);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  let fail = true;
  await mock(page, () => fail);
  await page.goto("/settings/skills");
  await expect(page.getByTestId("skills-settings-error")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await check(page, `${tag} failed`, "settings-title");
  fail = false;
  await page.getByTestId("skills-settings-retry").focus(); await page.keyboard.press("Enter");
  await expect(page.getByTestId("skills-settings-list")).toBeVisible();
  await check(page, `${tag} retried`, "skills-settings-heading");
  for (const id of ["skills-settings-list", "skills-settings-mcp-list"]) expect(await page.getByTestId(id).evaluate((l) => document.getElementById(l.getAttribute("aria-labelledby") ?? "")?.tagName), id).toBe("H3");
  const more = page.getByTestId("skills-settings-list").getByRole("button").first();
  await more.focus(); await page.keyboard.press("Enter"); await check(page, `${tag} more`);
  await page.keyboard.press("Escape"); await check(page, `${tag} escape changes nothing`, await focusedId(page));
});
