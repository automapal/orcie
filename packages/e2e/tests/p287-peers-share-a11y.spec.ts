import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #287 [automapal-orcie-fe-3]: Settings → Connections (pairing codes, other Orcies, sharing, invites, the shared name) by keyboard,
// at 1280 and 390, in English and 简体中文. Each control that hides itself leaves focus on the control that takes its place, the
// error text is tied to its box, a hovered primary button keeps its text readable, and nothing scrolls sideways.
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice) and must have 0 violations. The peer routes are mocked here, because the test server has no other Orcie.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  const row = e?.closest("[data-id]")?.getAttribute("data-id");
  return `${e?.dataset.testid ?? e?.tagName.toLowerCase()}${row ? "@" + row : ""}`;
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Text against background contrast of an element as drawn now (rgb() or color(srgb ...), both opaque here). */
const contrast = (page: Page, testid: string) => page.getByTestId(testid).evaluate((e) => {
  const rgb = (c: string) => {
    const m = /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(c);
    if (m) return [m[1], m[2], m[3]].map(Number);
    const n = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
    return n ? [n[1], n[2], n[3]].map((x) => Number(x) / 255) : [0, 0, 0];
  };
  const lum = (c: number[]) => { const [r, g, b] = c.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const s = getComputedStyle(e);
  const [a, b] = [lum(rgb(s.color)), lum(rgb(s.backgroundColor))].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
});

const now = Date.now();
const iso = (m: number) => new Date(now + m * 60000).toISOString();
const fp = "0a1b 2c3d 4e5f 6a7b 8c9d 0e1f";
async function mock(page: Page) {
  await page.route(/\/api\/session(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch(); const body = (await res.json()) as { features?: Record<string, unknown> };
    return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), invites: true, sharedAgents: true, remoteDms: true } } });
  });
  let peers = [
    { id: "p1", instanceId: "a".repeat(32), name: "Bravo's Orcie with a rather long name", fingerprint: fp, state: "active", confirmedByMe: true, confirmedByPeer: true, connected: true, lastSeenAt: iso(-3), via: "tunnel", address: "relay:bravo-long-name", createdAt: iso(-900) },
    { id: "p2", instanceId: "b".repeat(32), name: "Charlie", fingerprint: fp, state: "pending_confirm", confirmedByMe: false, confirmedByPeer: true, connected: false, via: "direct", address: "10.0.0.2", createdAt: iso(-5) },
  ];
  await page.route(/\/api\/peers(\?|$)/, (r) => r.fulfill({ json: { nameDomain: "user.orcie.automapal.com", peers, codes: [{ id: "c1", label: "laptop", expiresAt: iso(10) }] } }));
  await page.route(/\/api\/peers\/codes(\?|$)/, (r) => r.fulfill({ json: { id: "c2", code: "orcie-pair:1:" + "x".repeat(120), expiresAt: iso(10) } }));
  await page.route(/\/api\/peers\/codes\/[^/?]+$/, (r) => r.request().method() === "DELETE" ? r.fulfill({ status: 204 }) : r.fulfill({ json: { state: "waiting", expiresAt: iso(10) } }));
  await page.route(/\/api\/peers\/invites(\?|$)/, (r) => r.fulfill({ json: { invites: [
    { id: "i1", direction: "out", name: "delta-team", state: "code", code: "123456", expiresAt: iso(30) },
    { id: "i2", direction: "in", name: "echo-house", state: "code", code: "654321", expiresAt: iso(30) },
  ] } }));
  await page.route(/\/api\/peers\/rooms\/pending/, (r) => r.fulfill({ json: { pending: [] } }));
  await page.route(/\/api\/peers\/listener/, (r) => r.fulfill({ json: { listener: null } }));
  let shared = "Ann";
  await page.route(/\/api\/settings\/room-name/, async (r) => {
    if (r.request().method() === "PUT") shared = String((r.request().postDataJSON() as { name?: unknown }).name ?? "");
    return r.fulfill({ json: { name: shared } });
  });
  const shares = [{ agentId: "echo", name: "echo", role: "helper", shared: true, budgetPct: 20 }, { agentId: "fox", name: "fox", role: "", shared: false, budgetPct: 0 }];
  await page.route(/\/api\/peers\/p\d\/shared-agents(\?|$)/, (r) => r.fulfill({ json: { agents: shares } }));
  await page.route(/\/api\/peers\/p\d\/shared-agents\/\w+$/, (r) => r.fulfill({ json: {} }));
  await page.route(/\/api\/peers\/p\d\/agents(\?|$)/, (r) => r.fulfill({ json: { agents: [{ ref: "r1", name: "golf", role: "researcher" }], stale: false } }));
  await page.route(/\/api\/peers\/p\d$/, (r) => {
    if (r.request().method() !== "DELETE") return r.fallback();
    const id = new URL(r.request().url()).pathname.split("/").pop();
    peers = peers.filter((p) => p.id !== id);
    return r.fulfill({ status: 204 });
  });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test(`#287 Settings → Connections by keyboard, ${at}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await mock(page);
    const open = async () => { await page.goto("/settings/connections"); await expect(page.getByTestId("pair-row")).toHaveCount(2); };
    const row1 = page.locator('[data-testid="pair-row"][data-id="p1"]');
    const row2 = page.locator('[data-testid="pair-row"][data-id="p2"]');
    await open();
    await axeClean(page, `${at} default`);
    expect(await overflow(page), `${at} default`).toBeLessThanOrEqual(0);

    // A code: focus moves into its panel, and back to Make a code when it is cancelled.
    await page.getByTestId("pair-create").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("pair-code-panel")).toBeVisible();
    await axeClean(page, `${at} code`);
    expect(await overflow(page), `${at} code`).toBeLessThanOrEqual(0);
    await expect.poll(() => focused(page)).toBe("pair-code-copy");
    await page.getByTestId("pair-code-cancel").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-create");

    // Paste a code: focus moves to the box, and back to Enter a code on Cancel.
    await page.getByTestId("pair-enter").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("pair-paste-panel")).toBeVisible();
    await axeClean(page, `${at} paste`);
    await expect.poll(() => focused(page)).toBe("pair-paste");
    await page.getByTestId("pair-paste-panel").getByRole("button", { name: zh ? "取消" : "Cancel" }).focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-enter");

    // Check a pending pairing: the row's button stays put while the fingerprint shows.
    await row2.getByTestId("pair-row-check").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("pair-fingerprint-panel")).toBeVisible();
    await axeClean(page, `${at} fingerprint`);
    await expect.poll(() => focused(page)).toBe("pair-row-check@p2");

    // Share agents: the budget's error is tied to its box.
    await open();
    await row1.getByTestId("pair-row-share").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("share-panel")).toBeVisible();
    await axeClean(page, `${at} share`);
    const budget = page.locator('[data-testid="share-row"][data-id="echo"]').getByTestId("share-budget");
    await budget.fill("abc");
    await expect(budget).toHaveAttribute("aria-invalid", "true");
    await expect(budget).toHaveAccessibleDescription(await page.locator('[data-testid="share-row"][data-id="echo"]').getByTestId("share-budget-bad").innerText());
    await axeClean(page, `${at} share bad budget`);
    expect(await overflow(page), `${at} share`).toBeLessThanOrEqual(0);
    await page.getByTestId("share-close").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-row-share@p1");
    await row1.getByTestId("pair-row-theirs").focus(); await page.keyboard.press("Enter");
    await axeClean(page, `${at} theirs`);

    // Cut: focus moves to Cut for good, back to Cut on Keep, and to the next row once the pairing is gone.
    await open();
    await row1.getByTestId("pair-cut").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-cut-confirm@p1");
    await axeClean(page, `${at} cut confirm`);
    await row1.getByTestId("pair-cut-keep").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-cut@p1");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-cut-confirm@p1");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("pair-row")).toHaveCount(1);
    await expect.poll(() => focused(page)).toBe("pair-cut@p2");
    // The pending row's status (and every other step's text) reads at 4.5:1 or more: axe checks it here.
    await axeClean(page, `${at} after cut`);

    // Clear the shared name: Clear goes, focus moves to the name box.
    await page.getByTestId("shared-name-clear").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("shared-name-clear")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("shared-name-input");

    // A bad invite name: the error is tied to the box, and the hovered Send keeps its white text readable.
    const name = page.getByTestId("invite-name");
    await name.fill("Bad Name!"); await page.getByTestId("invite-send").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("invite-form-error")).toBeVisible();
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toHaveAccessibleDescription(await page.getByTestId("invite-form-error").innerText());
    await page.getByTestId("invite-send").hover();
    await expect.poll(() => contrast(page, "invite-send"), `${at} hovered Send`).toBeGreaterThanOrEqual(4.5);
    await axeClean(page, `${at} invite error`);
    expect(await overflow(page), `${at} end`).toBeLessThanOrEqual(0);
  });
}
