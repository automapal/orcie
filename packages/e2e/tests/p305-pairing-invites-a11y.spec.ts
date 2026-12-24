import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #305 [automapal-orcie-fe-2]: Settings → Connections (pairing, invites by name) and People → Invite links by keyboard, at 1280
// and 390, in English and 简体中文. A confirm is an alertdialog that Escape closes back to its opener; a busy button keeps focus
// (aria-disabled) and acts once; a refused code or name puts focus back in its field. If ORCIE_AXE names an axe.min.js file,
// each step is also checked with axe (WCAG 2.2 AA plus best practice). The peer and link routes are mocked, with slow answers so
// the busy states can be seen.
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const now = Date.now();
const iso = (m: number) => new Date(now + m * 60000).toISOString();
const fp = "0a1b 2c3d 4e5f 6a7b 8c9d 0e1f";
const calls = { cut: 0, invite: 0, accept: 0, create: 0, revoke: 0 };
async function mock(page: Page) {
  await page.route(/\/api\/session(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch(); const body = (await res.json()) as { features?: Record<string, unknown> };
    return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), invites: true, sharedAgents: true, remoteDms: true } } });
  });
  let peers = [
    { id: "p1", instanceId: "a".repeat(32), name: "Bravo's Orcie with a rather long name", fingerprint: fp, state: "active", confirmedByMe: true, confirmedByPeer: true, connected: true, lastSeenAt: iso(-3), via: "tunnel", address: "relay:bravo", createdAt: iso(-900) },
    { id: "p2", instanceId: "b".repeat(32), name: "Charlie", fingerprint: fp, state: "active", confirmedByMe: true, confirmedByPeer: true, connected: false, via: "direct", address: "10.0.0.2", createdAt: iso(-5) },
  ];
  await page.route(/\/api\/peers(\?|$)/, (r) => r.fulfill({ json: { nameDomain: "user.orcie.automapal.com", peers, codes: [] } }));
  await page.route(/\/api\/peers\/invites(\?|$)/, async (r) => {
    if (r.request().method() === "POST") { calls.invite++; await wait(600); return r.fulfill({ status: 404, json: { code: "name_unknown" } }); }
    return r.fulfill({ json: { invites: [{ id: "i2", direction: "in", name: "echo-house", state: "code", code: "654321", expiresAt: iso(30) }] } });
  });
  await page.route(/\/api\/peers\/invites\/i2\/accept/, async (r) => { calls.accept++; await wait(600); return r.fulfill({ json: {} }); });
  await page.route(/\/api\/peers\/rooms\/pending/, (r) => r.fulfill({ json: { pending: [] } }));
  await page.route(/\/api\/peers\/listener/, (r) => r.fulfill({ json: { listener: null } }));
  await page.route(/\/api\/settings\/room-name/, (r) => r.fulfill({ json: { name: "Ann" } }));
  await page.route(/\/api\/peers\/p\d$/, async (r) => {
    if (r.request().method() !== "DELETE") return r.fallback();
    calls.cut++; await wait(600);
    const id = new URL(r.request().url()).pathname.split("/").pop();
    peers = peers.filter((p) => p.id !== id);
    return r.fulfill({ status: 204 });
  });
  let links = [{ id: "l1", uses: 1, used: 0, expiresAt: iso(7 * 1440), letInWithoutAsking: false, role: "member", rooms: [], state: "active" }];
  await page.route(/\/api\/invite-links(\?|$)/, async (r) => {
    if (r.request().method() === "POST") {
      calls.create++; await wait(600);
      const row = { ...links[0]!, id: "l2" };
      links = [...links, row];
      return r.fulfill({ status: 201, json: { ...row, url: new URL("/join/AbCdEfGhIjKlMnOpQrStUv", r.request().url()).href } });
    }
    return r.fulfill({ json: { links } });
  });
  await page.route(/\/api\/invite-links\/[^/?]+$/, async (r) => {
    calls.revoke++; await wait(600);
    const id = new URL(r.request().url()).pathname.split("/").pop();
    links = links.filter((l) => l.id !== id);
    return r.fulfill({ status: 204 });
  });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test(`#305 Pairing + invites by keyboard, ${at}`, async ({ page }) => {
    Object.assign(calls, { cut: 0, invite: 0, accept: 0, create: 0, revoke: 0 });
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await mock(page);
    await page.goto("/settings/connections");
    await expect(page.getByTestId("pair-row")).toHaveCount(2);
    await axeClean(page, `${at} default`);
    expect(await overflow(page), `${at} default`).toBeLessThanOrEqual(0);
    const row1 = page.locator('[data-testid="pair-row"][data-id="p1"]');

    // Cut: an alertdialog that reads its question; Escape is Keep and goes back to Cut.
    await row1.getByTestId("pair-cut").focus(); await page.keyboard.press("Enter");
    const ask = row1.getByTestId("pair-cut-ask");
    await expect(ask).toHaveAttribute("role", "alertdialog");
    await expect(ask).toHaveAccessibleDescription(/Bravo/);
    await expect.poll(() => focused(page)).toBe("pair-cut-confirm@p1");
    await axeClean(page, `${at} cut ask`);
    expect(await overflow(page), `${at} cut ask`).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("pair-cut@p1");
    // A busy Cut keeps focus, ignores Escape and a second press, and cuts once.
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-cut-confirm@p1");
    await page.keyboard.press("Enter");
    await expect(row1.getByTestId("pair-cut-confirm")).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("pair-cut-confirm@p1");
    await page.keyboard.press("Enter"); await page.keyboard.press("Escape");
    await expect(page.getByTestId("pair-row")).toHaveCount(1);
    await expect.poll(() => focused(page)).toBe("pair-cut@p2");
    expect(calls.cut).toBe(1);

    // Enter a code: a bad one puts focus back in the box, tied to its error; Escape closes back to Enter a code.
    await page.getByTestId("pair-enter").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("pair-paste");
    await page.keyboard.type("not a code");
    await page.getByTestId("pair-accept").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("pair-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("pair-paste");
    await expect(page.getByTestId("pair-paste")).toHaveAttribute("aria-invalid", "true");
    await axeClean(page, `${at} bad code`);
    expect(await overflow(page), `${at} bad code`).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("pair-paste-panel")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("pair-enter");

    // Invite by name: a busy Invite keeps focus and sends once; the refusal puts focus back in the field.
    await page.getByTestId("invite-name").fill("nobody-here");
    await page.getByTestId("invite-send").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("invite-send")).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("invite-send");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("invite-form-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("invite-name");
    await expect(page.getByTestId("invite-name")).toHaveAccessibleDescription(await page.getByTestId("invite-form-error").innerText());
    expect(calls.invite).toBe(1);
    await axeClean(page, `${at} invite refused`);

    // An incoming invite: the code is read digit by digit; a busy Accept keeps focus and sends once.
    await expect(page.getByTestId("invite-in-code")).toHaveAttribute("role", "img");
    await page.getByTestId("invite-accept").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("invite-accept")).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("invite-accept@i2");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("invite-accept")).not.toHaveAttribute("aria-disabled", "true");
    expect(calls.accept).toBe(1);
    expect(await overflow(page), `${at} connections end`).toBeLessThanOrEqual(0);

    // People → Invite links: a busy Create keeps focus, makes one link and moves to it.
    await page.goto("/people");
    const sec = page.getByTestId("invite-links");
    await expect(sec.getByTestId("link-row")).toHaveCount(1);
    await axeClean(page, `${at} links`);
    await sec.getByTestId("link-new").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("link-single");
    await axeClean(page, `${at} link form`);
    expect(await overflow(page), `${at} link form`).toBeLessThanOrEqual(0);
    await sec.getByTestId("link-create").focus(); await page.keyboard.press("Enter");
    await expect(sec.getByTestId("link-create")).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("link-create");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("link-url");
    expect(calls.create).toBe(1);
    await axeClean(page, `${at} link made`);
    expect(await overflow(page), `${at} link made`).toBeLessThanOrEqual(0);
    await sec.getByTestId("link-done").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("link-new");

    // Revoke: Escape goes back to Revoke…; a busy Revoke sends once and leaves focus on New link.
    const l1 = sec.locator('[data-testid="link-row"][data-id="l1"]');
    await l1.getByTestId("link-revoke").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("link-revoke-cancel@l1");
    await axeClean(page, `${at} revoke ask`);
    await page.keyboard.press("Escape");
    await expect.poll(() => focused(page)).toBe("link-revoke@l1");
    await page.keyboard.press("Enter");
    await l1.getByTestId("link-revoke-confirm").focus(); await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(sec.getByTestId("link-row")).toHaveCount(1);
    await expect.poll(() => focused(page)).toBe("link-new");
    expect(calls.revoke).toBe(1);
    await axeClean(page, `${at} links end`);
    expect(await overflow(page), `${at} links end`).toBeLessThanOrEqual(0);
  });
}
