import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #329 [automapal-orcie-fe-2]: a11y pass on the connected agents (Settings → Safety) and a peer's shared agents (Settings →
// Connections), the same checks as #1126, at 1280 and 390, in English and 简体中文. Each busy button stays focusable (focus never
// falls to <body>) and a second press sends nothing; Escape does nothing while busy and, once idle, closes one layer; tap targets
// are 44px at 390; nothing scrolls sideways; axe (ORCIE_AXE=<axe.min.js>, WCAG 2.2 AA plus best practice) finds nothing.
// The connector and peer routes are stubbed: the e2e server has no live service and no other Orcie. Each held request waits
// for `release()` so the busy state can be looked at.
test.use({ bypassCSP: true });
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
const small = (page: Page, root: string) => page.evaluate((sel) => Array.from(document.querySelectorAll<HTMLElement>(`${sel} button:not(.link), ${sel} input:not([type=hidden]), ${sel} textarea`))
  .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 44; })
  .map((e) => `${e.dataset.testid ?? e.tagName} ${Math.round(e.getBoundingClientRect().height)}`), root);

/** A route answer that waits until released. */
function hold() {
  let go: () => void = () => {};
  const gate = new Promise<void>((r) => { go = r; });
  return { gate, release: () => go() };
}

const extra = [
  { id: "conn-acme", name: "Acme", connector: { service: "Acme Cloud", status: "connected" } },
  { id: "conn-research", name: "研究助手", connector: { service: "Example Agents", status: "connected" } },
];
async function stubConnectors(page: Page) {
  let base: Record<string, unknown> = {};
  let list = [...extra];
  const sent = { probes: 0, deletes: 0, connects: 0, gates: [] as ReturnType<typeof hold>[] };
  const next = () => { const h = hold(); sent.gates.push(h); return h.gate; };
  const agent = (x: (typeof extra)[number], status = x.connector.status) => ({ ...base, ...x, dmId: undefined, connector: { ...x.connector, status } });
  await page.route((u) => u.pathname === "/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Record<string, unknown>[] };
    base = body.agents.find((a) => a["id"] === "echo") ?? body.agents[0]!;
    body.agents = [...body.agents, ...list.map((x) => agent(x))];
    return route.fulfill({ response: res, json: body });
  });
  await page.route((u) => /^\/api\/connectors\/[^/]+\/probe$/.test(u.pathname), async (route) => {
    sent.probes++; await next();
    const id = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { probe: "ok", agent: agent(list.find((x) => x.id === id)!) } });
  });
  await page.route((u) => /^\/api\/connectors\/[^/]+\/signin$/.test(u.pathname), async (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { agent: agent(list.find((x) => x.id === id)!, "connected") } });
  });
  await page.route((u) => u.pathname === "/api/connectors", async (route: Route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.connects++; await next();
    const x = { id: "conn-new", name: "Nova", connector: { service: "Nova Labs", status: "login expired" } };
    list = [...list, x];
    return route.fulfill({ json: { agent: agent(x) } });
  });
  await page.route((u) => /^\/api\/connectors\/[^/]+$/.test(u.pathname), async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    sent.deletes++; await next();
    const id = new URL(route.request().url()).pathname.split("/")[3]!;
    const gone = list.find((x) => x.id === id)!;
    list = list.filter((x) => x.id !== id);
    return route.fulfill({ json: { agent: { ...base, id: gone.id, name: gone.name } } });
  });
  return sent;
}

const iso = (m: number) => new Date(Date.now() + m * 60000).toISOString();
async function stubPeers(page: Page) {
  const sent = { posts: 0, gates: [] as ReturnType<typeof hold>[] };
  await page.route(/\/api\/session(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch(); const body = (await res.json()) as { features?: Record<string, unknown> };
    return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), sharedAgents: true } } });
  });
  const peers = [{ id: "p1", instanceId: "a".repeat(32), name: "Bravo's Orcie with a rather long name", fingerprint: "0a1b 2c3d 4e5f 6a7b 8c9d 0e1f", state: "active", confirmedByMe: true, confirmedByPeer: true, connected: true, lastSeenAt: iso(-3), via: "tunnel", address: "relay:bravo", createdAt: iso(-900) }];
  await page.route(/\/api\/peers(\?|$)/, (r) => r.fulfill({ json: { nameDomain: "user.orcie.automapal.com", peers, codes: [] } }));
  await page.route(/\/api\/peers\/invites(\?|$)/, (r) => r.fulfill({ json: { invites: [] } }));
  await page.route(/\/api\/peers\/rooms\/pending/, (r) => r.fulfill({ json: { pending: [] } }));
  await page.route(/\/api\/peers\/listener/, (r) => r.fulfill({ json: { listener: null } }));
  await page.route(/\/api\/peers\/p1\/agents(\?|$)/, (r) => r.fulfill({ json: { agents: [{ ref: "r1", name: "golf", role: "researcher" }, { ref: "r2", name: "研究员", role: "" }], stale: false } }));
  await page.route(/\/api\/peers\/p1\/agents\/r\d\/messages(\?|$)/, async (r) => {
    if (r.request().method() !== "POST") return r.fulfill({ json: { messages: [] } });
    sent.posts++; const h = hold(); sent.gates.push(h); await h.gate;
    return r.fulfill({ status: 202, json: { dmId: "22222222-2222-4222-8222-222222222222" } });
  });
  return sent;
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  const setup = async (page: Page) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  };

  test(`#329 connected agents: busy buttons, Escape, targets, axe, ${at}`, async ({ page }) => {
    await setup(page);
    const sent = await stubConnectors(page);
    await page.goto("/settings/safety");
    const section = page.getByTestId("connected-agents-section");
    const acme = section.getByTestId("connector-card").filter({ hasText: "Acme" });
    await expect(acme).toHaveCount(1);
    await acme.scrollIntoViewIfNeeded();
    await axeClean(page, `${at} cards`);
    expect(await overflow(page), `${at} cards`).toBeLessThanOrEqual(0);
    if (w === 390) expect(await small(page, "[data-testid=connector-list]"), `${at} cards`).toEqual([]);

    // Check: it keeps focus while it runs and a second Enter sends nothing.
    await acme.getByTestId("connector-check").focus(); await page.keyboard.press("Enter");
    await expect(acme.getByTestId("connector-check")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    expect(await focused(page), `${at} check busy`).toBe("connector-check");
    sent.gates.at(-1)!.release();
    await expect(acme.getByTestId("connector-card-note")).toBeVisible();
    expect(sent.probes).toBe(1);
    await expect.poll(() => focused(page)).toBe("connector-check");

    // Disconnect: while it runs, focus stays on it, Escape leaves the question open and a second Enter sends nothing.
    await acme.getByTestId("connector-remove").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("connector-remove-no");
    await axeClean(page, `${at} disconnect confirm`);
    if (w === 390) expect(await small(page, "[data-testid=connector-list]"), `${at} confirm`).toEqual([]);
    await acme.getByTestId("connector-remove-yes").focus(); await page.keyboard.press("Enter");
    await expect(acme.getByTestId("connector-remove-yes")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(acme.getByTestId("connector-remove-confirm")).toBeVisible();
    expect(await focused(page), `${at} disconnect busy`).toBe("connector-remove-yes");
    sent.gates.at(-1)!.release();
    await expect(acme).toHaveCount(0);
    expect(sent.deletes).toBe(1);
    await expect.poll(() => focused(page)).not.toBe("body");

    // Connect: the consent's Allow keeps focus while it runs; Escape and a second Enter do nothing meanwhile.
    await section.getByTestId("connect-name").fill("Nova");
    await section.getByTestId("connect-service").fill("Nova Labs");
    await section.getByTestId("connect-endpoint").fill("https://nova.example.com/v1");
    await section.getByTestId("connect-credential").fill("sk-e2e-only");
    await section.getByTestId("connect-submit").click();
    const consent = page.getByTestId("connector-consent");
    await expect(consent).toBeVisible();
    await axeClean(page, `${at} consent`);
    expect(await overflow(page), `${at} consent`).toBeLessThanOrEqual(0);
    if (w === 390) expect(await small(page, "[data-testid=connector-consent]"), `${at} consent`).toEqual([]);
    await page.getByTestId("connector-consent-yes").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("connector-consent-yes")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(consent).toBeVisible();
    expect(await focused(page), `${at} consent busy`).toBe("connector-consent-yes");
    sent.gates.at(-1)!.release();
    await expect(consent).toHaveCount(0);
    expect(sent.connects).toBe(1);
    await expect(section.getByTestId("connector-card").filter({ hasText: "Nova" })).toHaveCount(1);
    await expect.poll(() => focused(page)).not.toBe("body");
  });

  test(`#329 a peer's shared agents: Message, Send busy, Escape, targets, axe, ${at}`, async ({ page }) => {
    await setup(page);
    const sent = await stubPeers(page);
    await page.goto("/settings/connections");
    await page.getByTestId("pair-row-theirs").click();
    const panel = page.getByTestId("peer-agents");
    await expect(panel.getByTestId("peer-agent")).toHaveCount(2);
    await axeClean(page, `${at} their agents`);
    expect(await overflow(page), `${at} their agents`).toBeLessThanOrEqual(0);
    if (w === 390) expect(await small(page, "[data-testid=peer-agents]"), `${at} their agents`).toEqual([]);
    const second = panel.locator('[data-testid=peer-agent][data-ref="r2"]').getByTestId("peer-agent-message");
    await expect(second).toHaveAccessibleDescription(/研究员/);

    await second.focus(); await page.keyboard.press("Enter");
    const dm = page.getByTestId("remote-dm");
    await expect(dm.getByTestId("remote-dm-empty")).toBeVisible();
    await dm.getByTestId("remote-dm-text").fill("hello");
    await axeClean(page, `${at} dm`);
    expect(await overflow(page), `${at} dm`).toBeLessThanOrEqual(0);
    if (w === 390) expect(await small(page, "[data-testid=remote-dm]"), `${at} dm`).toEqual([]);

    // Send keeps focus while sending; a second Enter and an Escape do nothing meanwhile.
    await dm.getByTestId("remote-dm-send").focus(); await page.keyboard.press("Enter");
    await expect(dm.getByTestId("remote-dm-send")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(dm).toBeVisible();
    expect(await focused(page), `${at} send busy`).toBe("remote-dm-send");
    sent.gates.at(-1)!.release();
    await expect.poll(() => focused(page)).toBe("remote-dm-text");
    expect(sent.posts).toBe(1);

    // Escape: the DM goes back to the list (focus on that agent's Message), then the list closes; focus never on <body>.
    await page.keyboard.press("Escape");
    await expect(dm).toHaveCount(0);
    await expect(second).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect.poll(() => focused(page)).not.toBe("body");
  });
}
