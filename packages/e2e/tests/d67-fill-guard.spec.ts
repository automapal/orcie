// D67 rule 4 (QA): vault_fill's guard against a real Chromium, not only jsdom. The sidecar's own fill function goes in through an
// isolated world over CDP, as main.mjs does; the guard (fillguard.mjs) answers from the same CDP facts main.mjs uses. QA's four
// read-backs: the snapshot, a page script, a listener set before the fill, and the request body.
import { chromium, expect, test, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import { FILL_FN } from "../../browser/src/fill.mjs";
import { BLANK, createFillGuard } from "../../browser/src/fillguard.mjs";

const SECRET = "S3cret-PW-123&x";
const ORIGIN = "https://login.example";
const FORM = `<!doctype html><title>Sign in</title><form method="post" action="/session"><label>Email <input type="email" name="u"></label>
<label>Password <input type="password" name="p"></label>
<button type="button" onclick="const p=document.querySelector('[name=p]');p.type=p.type==='password'?'text':'password'">Show password</button>
<button>Sign in</button></form>`;

async function world() {
  // As the sidecar runs it: no back/forward cache.
  const browser = await chromium.launch({ args: ["--disable-back-forward-cache"] });
  const ctx = await browser.newContext();
  const posted: string[] = [];
  await ctx.route(`${ORIGIN}/**`, async (r) => {
    const req = r.request();
    if (req.method() === "POST") { posted.push(req.postData() ?? ""); return r.fulfill({ status: 200, contentType: "text/html", body: "<title>Signed in</title><p>Welcome</p>" }); }
    return r.fulfill({ status: 200, contentType: "text/html", body: FORM });
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const targetId = ((await cdp.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } }).targetInfo.targetId;
  return { browser, ctx, page, cdp, targetId, posted };
}
const guardPage = (ctx: BrowserContext, cdp: CDPSession, targetId: string) => ({
  urls: async () => ctx.pages().map((p) => p.url()),
  loaderOf: async (t: string) => (t === targetId ? ((await cdp.send("Page.getFrameTree")) as { frameTree: { frame: { loaderId: string } } }).frameTree.frame.loaderId : undefined),
});
/** The sidecar's fill: origin check, rule 1, record, then FILL_FN in an isolated world. */
async function fill(g: ReturnType<typeof createFillGuard>, page: Page, cdp: CDPSession, targetId: string) {
  const { frameTree } = (await cdp.send("Page.getFrameTree")) as { frameTree: { frame: { id: string; url: string; loaderId: string } } };
  if (new URL(frameTree.frame.url).origin !== ORIGIN) return { error: "origin_mismatch" };
  if (g.scripted(ORIGIN)) return { error: "page_scripted" };
  g.filled(targetId, frameTree.frame.loaderId, SECRET, "ann@example.com");
  const { executionContextId } = (await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "orcie-fill" })) as { executionContextId: number };
  const r = (await cdp.send("Runtime.callFunctionOn", { functionDeclaration: FILL_FN, executionContextId, returnByValue: true, arguments: [{ value: ORIGIN }, { value: "ann@example.com" }, { value: SECRET }] })) as { result: { value: { ok?: boolean } } };
  void page;
  return r.result.value;
}

test.describe("D67 vault_fill guard in a real Chromium", () => {
  test("rule 2: the snapshot and the request body come back blanked; no page script while the filled page is open; back loads it empty", async () => {
    const w = await world();
    try {
      const g = createFillGuard();
      const gp = guardPage(w.ctx, w.cdp, w.targetId);
      await w.page.goto(`${ORIGIN}/`);
      expect(await fill(g, w.page, w.cdp, w.targetId)).toMatchObject({ ok: true });
      // QA's first read-back: Chromium's accessibility snapshot shows the password field's value in plain text...
      const snap = await w.page.locator("body").ariaSnapshot();
      const answer = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: snap }] } });
      // (whether or not this Chromium shows it, the answer the agent gets never has it)
      expect(g.outLine(answer)).not.toContain("S3cret");
      // QA's second: a page script reading the field. Refused while the filled page is open.
      expect(await g.before("browser_evaluate", { function: "() => document.querySelector('[name=p]').value" }, gp)).toMatchObject({ allow: false });
      // QA's fourth: press sign in; the request body has the password form-encoded. The agent's view of it is blanked.
      await w.page.getByRole("button", { name: "Sign in" }).click();
      await w.page.waitForURL(`${ORIGIN}/session`);
      expect(w.posted[0]).toContain(`p=${encodeURIComponent(SECRET)}`);
      expect(g.outLine(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: `POST ${ORIGIN}/session\n${w.posted[0]}` }] } }))).not.toContain("S3cret");
      expect(g.outLine(JSON.stringify({ result: { text: w.posted[0] } }))).toContain(BLANK);
      // A new document: scripts are allowed again.
      expect((await g.before("browser_evaluate", {}, gp)).allow).toBe(true);
      // Back: no back/forward cache, so it is a new, empty document, not the filled one.
      await w.page.goBack();
      await w.page.waitForURL(`${ORIGIN}/`);
      expect(await w.page.locator("[name=p]").inputValue()).toBe("");
      expect((await g.before("browser_evaluate", {}, gp)).allow).toBe(true);
    } finally { await w.browser.close(); }
  });

  test("QA on b0c64b2: after a fill, 'Show password' puts it in pixels, so a screenshot is refused while the filled page is open", async () => {
    const w = await world();
    try {
      const g = createFillGuard();
      const gp = guardPage(w.ctx, w.cdp, w.targetId);
      await w.page.goto(`${ORIGIN}/`);
      expect(await fill(g, w.page, w.cdp, w.targetId)).toMatchObject({ ok: true });
      // the click is a safe step, and the page now shows the password as text
      expect((await g.before("browser_click", { element: "Show password" }, gp)).allow).toBe(true);
      await w.page.getByRole("button", { name: "Show password" }).click();
      expect(await w.page.locator("[name=p]").getAttribute("type")).toBe("text");
      expect(await g.before("browser_take_screenshot", {}, gp)).toMatchObject({ allow: false, reason: expect.stringContaining("screenshots are refused") });
      // signed in: a new document, so a screenshot is allowed again
      await w.page.getByRole("button", { name: "Sign in" }).click();
      await w.page.waitForURL(`${ORIGIN}/session`);
      expect((await g.before("browser_take_screenshot", {}, gp)).allow).toBe(true);
    } finally { await w.browser.close(); }
  });
  test("rule 1: a listener set by a page script before the fill would catch the password; so a scripted origin is never filled", async () => {
    const w = await world();
    try {
      const g = createFillGuard();
      const gp = guardPage(w.ctx, w.cdp, w.targetId);
      await w.page.goto(`${ORIGIN}/`);
      // QA's third read-back, the agent's browser_evaluate before the fill (passed by the guard, which notes the origin)...
      expect((await g.before("browser_evaluate", {}, gp)).allow).toBe(true);
      await w.page.evaluate(() => { document.addEventListener("input", (e) => { localStorage.setItem("stash", (e.target as HTMLInputElement).value); }, true); });
      await g.after("browser_evaluate", gp);
      // ...the sidecar refuses the fill on that origin.
      expect(await fill(g, w.page, w.cdp, w.targetId)).toEqual({ error: "page_scripted" });
      expect(await w.page.evaluate(() => localStorage.getItem("stash"))).toBeNull();
      // Without the rule the listener would have caught it: the same fill function, unguarded, in a real Chromium.
      const { frameTree } = (await w.cdp.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
      const { executionContextId } = (await w.cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "probe" })) as { executionContextId: number };
      await w.cdp.send("Runtime.callFunctionOn", { functionDeclaration: FILL_FN, executionContextId, returnByValue: true, arguments: [{ value: ORIGIN }, { value: "" }, { value: "probe-value-1" }] });
      expect(await w.page.evaluate(() => localStorage.getItem("stash"))).toBe("probe-value-1");
      // A new page of that origin is still refused: what a script left behind (a worker, an opener) outlives one document.
      await w.page.goto(`${ORIGIN}/again`);
      expect(await fill(g, w.page, w.cdp, w.targetId)).toEqual({ error: "page_scripted" });
    } finally { await w.browser.close(); }
  });
});
