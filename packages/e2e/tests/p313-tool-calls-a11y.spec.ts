import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// #313 [automapal-orcie-fe-2] The tool calls under an agent's reply (ToolCalls) and a call's Input and output (CallDetail), by
// keyboard at 1280 and 390, in English and 简体中文. Enter on the summary opens the list; a call's detail that fails to load
// says so, and Try again keeps focus in the detail box while it loads and after; Show all says it is open and the text box that
// now scrolls takes a Tab stop; Esc closes the detail (focus on its button), then the list (focus on its summary); a withheld
// and an expired call read as such. Nothing scrolls sideways, and if ORCIE_AXE names an axe.min.js file the list has 0 axe
// violations (WCAG 2.2 AA plus best practice) at each step. The reply is real (echo, scripted); its calls and their details are
// fed from here, and the reload waits at a gate the test opens, so the loading state can be seen.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // Only the calls are checked: the rest of the chat has its own specs.
    const r = await w.axe.run({ include: [['[data-testid="tool-calls"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const lines = (n: number) => Array.from({ length: n }, (_, i) => `result line ${i + 1}: a fairly long line of tool output that wraps on a phone`).join("\n");

const RECALL = 9_313_001, VAULT = 9_313_002, OLD = 9_313_003;
async function mockCalls(page: Page, replySeq: number) {
  let open = () => {};
  let gate = Promise.resolve();
  const hold = () => { gate = new Promise<void>((res) => { open = res; }); };
  hold();
  const state = { recallGets: 0, release: () => { const o = open; hold(); o(); } };
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
  const entry = (id: number, tool: string, summary: string, s: number) => ({ id, agentId: "echo", conversationId: ECHO_DM, tool, summary, startedAt: at(s), endedAt: at(s + 1), ok: true, replySeq, hasDetail: true });
  await page.route(/\/api\/activity\?/, async (r: Route) => {
    if (!new URL(r.request().url()).searchParams.get("conversationId")) return r.fallback();
    await r.fulfill({ json: { entries: [entry(RECALL, "recall", "notes about the espresso grinder", 0), entry(VAULT, "vault_get", "linear", 2), entry(OLD, "remember", "a note", 4)] } });
  });
  await page.route(/\/api\/activity\/\d+\/detail/, async (r: Route) => {
    const id = Number(new URL(r.request().url()).pathname.split("/")[3]);
    if (id === RECALL) {
      state.recallGets += 1;
      if (state.recallGets === 1) return r.fulfill({ status: 500, json: { error: "internal" } });
      await gate;
      return r.fulfill({ json: { input: '{"query":"espresso grinder"}', inputBytes: 28, inputTruncated: false, output: lines(30), outputBytes: 2400, outputTruncated: false, withheld: false } });
    }
    if (id === VAULT) return r.fulfill({ json: { input: '{"service":"linear"}', inputBytes: 20, inputTruncated: false, output: null, outputBytes: 41, outputTruncated: false, withheld: true } });
    return r.fulfill({ status: 404, json: { error: "not found" } });
  });
  return state;
}

const words = {
  en: { show: "Input and output", hide: "Hide input and output", retry: "Try again", less: "Show less", withheld: "Withheld: vault output is never kept", none: "Nothing was kept for this call", count: "3 tool calls" },
  "zh-CN": { show: "输入和输出", hide: "隐藏输入和输出", retry: "重试", less: "收起", withheld: "已隐藏：密码库的输出从不保存", none: "这次调用没有保留任何内容", count: "3" },
} as const;

for (const lang of ["en", "zh-CN"] as const) for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`tool calls and their input and output by keyboard at ${w}, ${lang}`, async ({ page }) => {
    const t = words[lang];
    const session = await signInAsOwner(page.request);
    const tag = letters();
    const text = `calls ${tag}`;
    expect((await control("POST", "/api/test/script", { replies: [{ text }] })).status).toBe(200);
    expect((await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `p313 ${tag}`, clientMessageId: `p313-${tag}` }, headers: { [CSRF]: session.csrfToken } })).ok()).toBe(true);
    type M = { seq: number; text: string; senderRole: string };
    let seq = 0;
    await expect.poll(async () => {
      const ms = ((await (await page.request.get(`/api/conversations/${ECHO_DM}/messages`)).json()) as { messages: M[] }).messages;
      seq = ms.find((m) => m.senderRole === "agent" && m.text === text)?.seq ?? 0;
      return seq;
    }, { timeout: 15_000 }).toBeGreaterThan(0);
    const state = await mockCalls(page, seq);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/c/${ECHO_DM}`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);

    const post = page.getByTestId("message").filter({ hasText: text });
    const list = post.getByTestId("tool-calls");
    const summary = list.locator("summary");
    await expect(summary).toContainText(t.count);
    await axeClean(page, `${w} ${lang} closed`);

    // Enter on the summary opens the list; Tab goes to the first call's button.
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(list.getByTestId("tool-call")).toHaveCount(3);
    const recall = list.getByTestId("tool-call").filter({ hasText: "recall" });
    const toggle = recall.getByTestId("call-detail-toggle");
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("call-detail-toggle");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveText(t.show);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await axeClean(page, `${w} ${lang} open list`);

    // It fails first: an alert with Try again. Try again keeps focus in the box while it loads and when it has loaded.
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveText(t.hide);
    const box = recall.getByTestId("call-detail");
    await expect(box.getByTestId("call-detail-error")).toHaveAttribute("role", "alert");
    await expect(toggle).toBeFocused();
    await axeClean(page, `${w} ${lang} error`);
    const retry = box.getByTestId("call-detail-retry");
    await expect(retry).toHaveText(t.retry);
    await retry.focus();
    await page.keyboard.press("Enter");
    // #237 [automapal-orcie-frontend]: Loading is read from the detail's one persistent status.
    await expect(box.getByTestId("call-detail-loading")).toBeVisible();
    await expect(recall.getByTestId("call-detail-status")).toHaveAttribute("role", "status");
    await expect(box).toBeFocused();
    await axeClean(page, `${w} ${lang} loading`);
    state.release();
    const out = box.getByTestId("call-output");
    await expect(out.getByTestId("call-output-pre")).toContainText("result line 1:");
    await expect(box).toBeFocused();
    expect(state.recallGets).toBe(2);
    expect(await sideways(page), `${w} ${lang} detail: sideways`).toBeLessThanOrEqual(0);
    await axeClean(page, `${w} ${lang} detail`);

    // Show all: says it is open; the text box now scrolls and takes a Tab stop. Copy is announced.
    const more = out.getByTestId("call-output-more");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(more).toHaveText(t.less);
    await expect(more).toBeFocused();
    const pre = out.getByTestId("call-output-pre");
    await expect(pre).toHaveAttribute("tabindex", "0");
    await page.keyboard.press("Shift+Tab");
    await expect(pre).toBeFocused();
    await page.keyboard.press("End");
    await expect.poll(() => pre.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
    await out.getByTestId("call-output-copy").focus();
    await page.keyboard.press("Enter");
    await expect(out.getByTestId("call-output-copy-status")).not.toBeEmpty();
    expect(await sideways(page), `${w} ${lang} all: sideways`).toBeLessThanOrEqual(0);
    if (w === 390) for (const b of [toggle, more, out.getByTestId("call-output-copy")]) expect((await b.boundingBox())!.height, "a 44 px tap target on a phone").toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: test.info().outputPath(`p313-detail-${w}-${lang}.png`) });
    await axeClean(page, `${w} ${lang} show all`);

    // Esc in the text box closes the detail, focus on its button; Esc again closes the list, focus on its summary.
    await pre.focus();
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(list).toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(list).not.toHaveAttribute("open", "");
    await expect(summary).toBeFocused();

    // A vault call's output was withheld; an old call kept nothing. Esc from each button closes what it opened.
    await page.keyboard.press("Enter");
    for (const [tool, says] of [["vault_get", t.withheld], ["remember", t.none]] as const) {
      const row = list.getByTestId("tool-call").filter({ hasText: tool });
      const btn = row.getByTestId("call-detail-toggle");
      await btn.focus();
      await page.keyboard.press("Enter");
      await expect(row.getByTestId("call-detail")).toContainText(says);
      expect(await sideways(page), `${w} ${lang} ${tool}: sideways`).toBeLessThanOrEqual(0);
      await axeClean(page, `${w} ${lang} ${tool}`);
      await page.keyboard.press("Escape");
      await expect(row.getByTestId("call-detail")).toHaveCount(0);
      await expect(btn).toBeFocused();
    }
    await page.screenshot({ path: test.info().outputPath(`p313-calls-${w}-${lang}.png`) });
  });
}
