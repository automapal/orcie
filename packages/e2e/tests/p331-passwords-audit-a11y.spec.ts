import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #331 [automapal-orcie-fe-2]: a11y pass on Passwords and the Audit log, the same checks as #1126, at 1280 and 390, in English
// and 简体中文. Each busy button stays focusable (focus never falls to <body>) and a second press sends nothing; Escape does
// nothing while a write runs and, once idle, leaves one layer; repeated row buttons are described by their row; tap targets are
// 44px at 390; nothing scrolls sideways; axe (ORCIE_AXE=<axe.min.js>, WCAG 2.2 AA plus best practice) finds nothing.
// The vault and audit routes are stubbed (vault writes need an owner past 2FA); each held write waits for `release()`.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName.toLowerCase());
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Buttons and fields under `root` shorter than 44px (link-styled buttons are inline text, so not counted). */
const small = (page: Page, root: string) => page.evaluate((sel) => Array.from(document.querySelectorAll<HTMLElement>(`${sel} button:not(.link):not(.gs-link), ${sel} input:not([type=hidden]):not([type=checkbox]), ${sel} textarea`))
  .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 44; })
  .map((e) => `${e.dataset.testid ?? e.tagName} ${Math.round(e.getBoundingClientRect().height)}`), root);
/** The text the element's aria-describedby points at. */
const described = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => (el.getAttribute("aria-describedby") ?? "")
  .split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `#${id} missing`).join(" "));
/** Two presses in one tick, before React re-renders the first one's busy state. */
const pressTwice = (page: Page, testid: string) => page.getByTestId(testid).evaluate((el: HTMLElement) => { el.click(); el.click(); });

function hold() {
  let go: () => void = () => {};
  const gate = new Promise<void>((r) => { go = r; });
  return { gate, release: () => go() };
}

const at0 = "2026-12-01T10:00:00.000Z";
type V = { id: string; service: string; grantedTo: string[]; [k: string]: unknown };
const vaultEntries = (): V[] => [
  { id: "v_alpha0001", service: "alpha", account: "me@example.com", grantedTo: [], createdAt: at0, updatedAt: at0 },
  { id: "v_bravo0001", service: "bravo", account: "you@example.com", url: "https://login.example/signin", grantedTo: [], createdAt: at0, updatedAt: at0 },
  { id: "v_ghbot0001", service: "ghbot", account: "", kind: "code_host", host: "github.com", access: "read", grantedTo: [], grantPrefixes: [], excludePrefixes: [], createdAt: at0, updatedAt: at0 },
];
async function stubVault(page: Page) {
  let list = vaultEntries();
  const sent = { patches: 0, deletes: 0, grants: 0, gates: [] as ReturnType<typeof hold>[] };
  const next = () => { const h = hold(); sent.gates.push(h); return h.gate; };
  await page.route((u) => u.pathname === "/api/vault", (r: Route) => (r.request().method() === "GET" ? r.fulfill({ json: { entries: list } }) : r.fallback()));
  await page.route((u) => /^\/api\/vault\/v_[A-Za-z0-9_-]+(\/grants)?$/.test(u.pathname), async (r: Route) => {
    const path = new URL(r.request().url()).pathname;
    const id = path.split("/")[3]!;
    const method = r.request().method();
    const entry = list.find((x) => x.id === id)!;
    if (method === "DELETE") { sent.deletes++; await next(); list = list.filter((x) => x.id !== id); return r.fulfill({ json: { ok: true } }); }
    if (method === "PATCH") { sent.patches++; await next(); const n = { ...entry, ...(r.request().postDataJSON() as object) } as V; list = list.map((x) => (x.id === id ? n : x)); return r.fulfill({ json: n }); }
    if (method === "PUT") { sent.grants++; await next(); const body = r.request().postDataJSON() as { agentIds: string[] }; const n = { ...entry, grantedTo: body.agentIds }; list = list.map((x) => (x.id === id ? n : x)); return r.fulfill({ json: n }); }
    return r.fallback();
  });
  return sent;
}

const iso = (m: number) => new Date(Date.now() - m * 60000).toISOString();
/** A first page of 100 audit rows (so Load older shows), each naming `room`; Load older answers `older` after release. */
async function stubAudit(page: Page, room: string, older: (before: number) => object[]) {
  const sent = { older: 0, gates: [] as ReturnType<typeof hold>[] };
  await page.route((u) => u.pathname === "/api/audit", async (r: Route) => {
    const before = new URL(r.request().url()).searchParams.get("before");
    if (!before) return r.fulfill({ json: { entries: Array.from({ length: 100 }, (_, i) => ({ id: 1000 - i, at: iso(i), kind: "room.renamed", conversationId: room, detail: "" })) } });
    sent.older++; const h = hold(); sent.gates.push(h); await h.gate;
    return r.fulfill({ json: { entries: older(Number(before)) } });
  });
  return sent;
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  const setup = async (page: Page) => {
    const s = await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    return s;
  };

  test(`#331 passwords: busy buttons, Escape, row names, targets, axe, ${at}`, async ({ page }) => {
    await setup(page);
    const sent = await stubVault(page);
    await page.goto("/settings/passwords");
    await expect(page.getByTestId("vault-open-alpha")).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} list`);

    // The details: Edit and Delete repeat on every row, so each is described by its row's name.
    await page.getByTestId("vault-open-alpha").click();
    await expect(page.getByTestId("vault-edit-alpha")).toBeVisible();
    expect(await described(page, '[data-testid="vault-edit-alpha"]')).toBe("alpha");
    expect(await described(page, '[data-testid="vault-remove-alpha"]')).toBe("alpha");
    expect(await described(page, '[data-testid="vault-set-site-alpha"]')).toBe("alpha");
    if (w === 390) expect(await small(page, '[data-testid="passwords-page"]')).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} details`);

    // Edit: Escape from a plain field (not only the secret field) goes back to the details, focus on Edit.
    await page.getByTestId("vault-edit-alpha").click();
    await expect(page.getByTestId("vault-form-alpha")).toBeVisible();
    if (w === 390) expect(await small(page, '[data-testid="vault-form-alpha"]')).toEqual([]);
    await axeClean(page, `${at} edit`);
    await page.getByTestId("vault-form-alpha").locator("input").first().focus();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("vault-form-alpha")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("vault-edit-alpha");

    // Save twice in one tick: one PATCH; Save stays focusable and Escape does nothing while it runs.
    await page.getByTestId("vault-edit-alpha").click();
    const form = page.getByTestId("vault-form-alpha");
    await form.locator("input").first().fill("new@example.com");
    const save = form.locator('button[aria-disabled], button.primary').first();
    const saveId = await save.getAttribute("data-testid");
    await save.focus();
    await save.evaluate((el: HTMLElement) => { el.click(); el.click(); });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(form).toBeVisible();
    expect(sent.patches).toBe(1);
    sent.gates[0]!.release();
    await expect(form).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("vault-edit-alpha");
    expect(saveId).toBeTruthy();

    // Delete asks: Escape goes back with focus on Delete; then confirm twice sends one DELETE, Escape waits, focus on Add.
    await page.getByTestId("vault-remove-alpha").click();
    await expect(page.getByTestId("vault-remove-confirm-alpha")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("vault-remove-ask-alpha")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("vault-remove-alpha");
    await page.getByTestId("vault-remove-alpha").click();
    await pressTwice(page, "vault-remove-confirm-alpha");
    await expect(page.getByTestId("vault-remove-confirm-alpha")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("vault-remove-cancel-alpha")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("vault-remove-ask-alpha")).toBeVisible();
    expect(await focused(page)).toBe("vault-remove-confirm-alpha");
    expect(sent.deletes).toBe(1);
    sent.gates[1]!.release();
    await expect(page.getByTestId("vault-entry-alpha")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("vault-add");

    // A code host's Agents form: described by its row, Escape goes back with focus on Agents.
    await page.getByTestId("vault-open-ghbot").click();
    expect(await described(page, '[data-testid="vault-share-ghbot"]')).toBe("github.com"); // a code host row is titled by its host
    await page.getByTestId("vault-share-ghbot").click();
    await expect(page.getByTestId("vault-share-form-ghbot")).toBeVisible();
    if (w === 390) expect(await small(page, '[data-testid="vault-share-form-ghbot"]')).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} share`);
    await page.getByTestId("vault-share-form-ghbot").locator("button").first().focus();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("vault-share-form-ghbot")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("vault-share-ghbot");
  });

  test(`#331 audit: Load older once, focus, row names, targets, axe, ${at}`, async ({ page }) => {
    test.setTimeout(90_000);
    const s = await setup(page);
    const made = await page.request.post("/api/rooms", { data: { title: `p331 audit ${w}${zh ? "zh" : ""}`, agentIds: ["echo"] }, headers: { [CSRF]: s.csrfToken } });
    expect(made.ok(), await made.text()).toBe(true);
    const { id: room } = (await made.json()) as { id: string };
    // The first Load older brings 100 more (the button stays); the second brings nothing new, so the button goes.
    const sent = await stubAudit(page, room, (before) => (before > 850
      ? Array.from({ length: 100 }, (_, i) => ({ id: before - 1 - i, at: iso(200 + i), kind: "room.renamed", conversationId: room, detail: "" }))
      : []));
    await page.goto("/audit");
    await expect(page.getByTestId("audit-row")).toHaveCount(100);
    await expect.poll(() => focused(page)).toBe("audit-title");

    // Each row's room link is described by what happened in that row.
    const what = await page.getByTestId("audit-row").first().locator("b").textContent();
    expect(await described(page, '[data-testid="audit-conversation"]')).toBe(what);
    if (w === 390) expect(await small(page, '[data-testid="audit-page"]')).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} audit`);

    // Two presses in one tick: one read; the button keeps focus while it loads.
    const more = page.getByTestId("audit-more");
    await more.focus();
    await pressTwice(page, "audit-more");
    await expect(more).toHaveAttribute("aria-disabled", "true");
    await expect(more).toBeFocused();
    expect(sent.older).toBe(1);
    sent.gates[0]!.release();
    await expect(page.getByTestId("audit-row")).toHaveCount(200);
    await expect(more).toBeFocused();

    // A last page with nothing new: the button goes and focus lands on the last row, not on <body>.
    await more.press("Enter");
    await expect.poll(() => sent.older).toBe(2);
    sent.gates[1]!.release();
    await expect(more).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("audit-row");
    await expect(page.getByTestId("audit-row").last()).toBeFocused();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} audit end`);
  });
}
