import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Agent detail a11y [automapal-orcie-fe]: by keyboard at 390px, en and zh-CN, across the profile form's Profile (job fields, starting
// memory, skills picker), Runbooks and History tabs. The tabs are ARIA tabs (one tab stop, arrows, Home/End), and focus lands on the
// next useful control after each action instead of falling to <body>. axe-core 4.x (wcag2a/aa, wcag21a/aa, wcag22aa, best-practice)
// was run by hand on each state below at 390 and 1280 in both locales (the repo has no axe dependency): before the fix, a critical
// aria-allowed-attr (aria-pressed on role=tab) and a serious color-contrast on the hovered selected tab (1.1:1); after it, none.
// The runbooks and history routes are stubbed as in f576-autonomous-ui.spec.ts, and echo is shown as a Claude container agent.

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
type Version = { v: number; at: string; by: "agent" | "owner"; field?: "instructions" | "skills"; runbook?: string; from: string | null; to: string | null; revertOf?: number };
type Proposal = { id: string; agentId: string; createdAt: string; reason: "member_input" | "tainted"; state: "held" | "approved" | "rejected"; field?: "instructions" | "skills"; runbook?: string; from: string | null; to: string | null; decidedAt?: string };
type Runbook = { name: string; text: string; updatedAt: string };
const skills = [
  { name: "review-pr", source: { kind: "user" }, description: "Reviews a pull request", files: 3, bytes: 5120 },
  { name: "deploy", source: { kind: "plugin", plugin: "ops-tools" }, description: "Ships it", files: 1, bytes: 900 },
];
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName ?? "");
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function stub(page: Page, agentId: string) {
  const prefix = `/api/agents/${agentId}`;
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === agentId) { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/local\/skills(\?|$)/, (r) => r.fulfill({ json: { skills, picked: ["review-pr"], folders: [],
    diff: new URL(r.request().url()).searchParams.has("name") ? { added: ["deploy/SKILL.md"], changed: [], removed: [] } : { added: [], changed: [], removed: [] } } }));
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [], picked: [] } }));
  let nextV = 4;
  let versions: Version[] = [
    { v: 3, at: "2026-12-18T09:30:00Z", by: "agent", field: "instructions", from: "Write plainly.", to: "Write clearly and plainly." },
    { v: 2, at: "2026-12-18T09:00:00Z", by: "owner", runbook: "deploy", from: null, to: "# Deploy\nRun tests." },
    { v: 1, at: "2026-12-18T08:30:00Z", by: "agent", field: "skills", from: "Writing", to: "Writing, editing" },
  ];
  let held: Proposal[] = [
    { id: "prop-instructions", agentId, createdAt: "2026-12-18T09:50:00Z", reason: "member_input", state: "held", field: "instructions", from: "Write clearly and plainly.", to: "Write with care." },
    { id: "prop-runbook", agentId, createdAt: "2026-12-18T09:40:00Z", reason: "tainted", state: "held", runbook: "deploy", from: "# Deploy\nRun tests.", to: "# Deploy\nRun all tests." },
  ];
  const runbooks: Record<string, Runbook> = {
    deploy: { name: "deploy", text: "# Deploy\nRun tests.", updatedAt: "2026-12-18T09:00:00Z" },
    notes: { name: "notes", text: "Room notes.", updatedAt: "2026-12-17T09:00:00Z" },
  };

  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(new RegExp(`/api/agents/${agentId}/(?:profile|runbooks|proposals)`), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const sub = url.pathname.slice(prefix.length);
    const method = req.method();
    if (method === "GET" && sub === "/profile/history") return json(route, { versions });
    if (method === "POST" && sub === "/profile/revert") {
      const body = req.postDataJSON() as { v?: number };
      const old = versions.find((v) => v.v === body.v);
      if (!old) return json(route, { code: "bad_version" }, 404);
      const nv: Version = { v: nextV++, at: "2026-12-18T11:30:00Z", by: "owner", ...(old.field ? { field: old.field } : { runbook: old.runbook! }), from: old.to, to: old.from, revertOf: old.v };
      versions = [nv, ...versions];
      return json(route, { version: nv });
    }
    if (method === "GET" && sub === "/proposals") {
      const state = url.searchParams.get("state") ?? "held";
      return json(route, { proposals: held.filter((p) => p.state === state) });
    }
    const decision = /^\/proposals\/([^/]+)\/(approve|reject)$/.exec(sub);
    if (method === "POST" && decision) {
      const pid = decodeURIComponent(decision[1]!), action = decision[2]!;
      const p = held.find((x) => x.id === pid);
      if (!p) return json(route, { code: "proposal_missing" }, 404);
      const decided: Proposal = { ...p, state: action === "approve" ? "approved" : "rejected", decidedAt: "2026-12-18T11:00:00Z" };
      held = held.filter((x) => x.id !== pid);
      if (action === "reject") return json(route, { proposal: decided });
      const nv: Version = { v: nextV++, at: "2026-12-18T11:00:00Z", by: "owner", ...(p.field ? { field: p.field } : { runbook: p.runbook! }), from: p.from, to: p.to };
      versions = [nv, ...versions];
      return json(route, { proposal: decided, version: nv });
    }
    if (method === "GET" && sub === "/runbooks") {
      return json(route, { runbooks: Object.values(runbooks).map((r) => ({ name: r.name, bytes: bytes(r.text), updatedAt: r.updatedAt })).sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (sub.startsWith("/runbooks/")) {
      const name = decodeURIComponent(sub.slice("/runbooks/".length));
      if (method === "GET") {
        const r = runbooks[name];
        return r ? json(route, { name: r.name, text: r.text, bytes: bytes(r.text), updatedAt: r.updatedAt }) : json(route, { code: "runbook_missing" }, 404);
      }
      if (method === "PUT") {
        const text = (req.postDataJSON() as { text?: string }).text ?? "";
        const r: Runbook = { name, text, updatedAt: "2026-12-18T11:15:00Z" };
        runbooks[name] = r;
        return json(route, { name, text, bytes: bytes(text), updatedAt: r.updatedAt });
      }
      if (method === "DELETE") {
        delete runbooks[name];
        return json(route, { ok: true });
      }
    }
    return route.fallback();
  });


}

for (const loc of ["en", "zh-CN"] as const) {
  test(`agent detail a11y: tabs, skills, runbooks and history by keyboard (${loc} 390)`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    const all = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    const echo = all.agents.find((a) => a.id === "echo")!;
    await stub(page, echo.id);
    await page.goto(`/c/${echo.dmId}`);
    await page.getByTestId("edit-profile").click();
    const tab = (id: string) => page.getByTestId(`profile-tab-${id}`);
    await expect(page.getByRole("tablist")).toBeVisible();
    await expect(page.getByTestId("skills-list")).toBeVisible();
    expect(await sideways(page)).toBe(0);

    // Tabs: one tab stop, aria-selected (no aria-pressed); arrows and Home move the selection with focus; Tab leaves the tablist.
    for (const id of ["profile", "runbooks", "history"]) await expect(tab(id)).not.toHaveAttribute("aria-pressed");
    await expect(tab("runbooks")).toHaveAttribute("tabindex", "-1");
    await tab("profile").focus();
    await page.keyboard.press("ArrowRight");
    await expect(tab("runbooks")).toBeFocused();
    await expect(tab("runbooks")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("profile-panel-runbooks")).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(tab("history")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(tab("profile")).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await focused(page)).not.toMatch(/^profile-tab-/);
    // The hovered selected tab keeps a dark accent under its light text (it went light grey, 1.1:1); main's #285 rule darkens it slightly.
    await tab("profile").hover();
    await expect.poll(() => tab("profile").evaluate((el) => {
      const s = getComputedStyle(el);
      const lum = (c: string) => {
        const scale = c.startsWith("color(") ? 1 : 255; // color-mix computes to color(srgb 0-1 ...), plain colours to rgb(0-255 ...)
        const [r = 0, g = 0, b = 0] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map((n) => { const v = Number(n) / scale; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const a = lum(s.color), b = lum(s.backgroundColor);
      const hi = Math.max(a, b), lo = Math.min(a, b);
      return (hi + 0.05) / (lo + 0.05) >= 4.5;
    })).toBe(true);

    // Skills: Review moves focus to the review card, Cancel back to Review.
    await page.getByTestId("skill-pick").nth(1).focus();
    await page.keyboard.press("Space");
    await page.getByTestId("skills-review-open").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("skills-review")).toBeFocused();
    await expect(page.getByTestId("skills-diff-added")).toContainText("deploy/SKILL.md");
    await page.getByTestId("skills-review-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("skills-review-open")).toBeFocused();

    // Runbooks: open focuses the text; the delete ask takes focus and Escape returns it to Delete; save and Cancel move it on.
    await tab("profile").focus();
    await page.keyboard.press("ArrowRight");
    const deploy = page.locator('[data-testid="runbook-row"][data-name="deploy"]');
    await deploy.getByTestId("runbook-open").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("runbook-text")).toBeFocused();
    await page.getByTestId("runbook-delete").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("runbook-delete-cancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("runbook-delete")).toBeFocused();
    await expect(page.getByTestId("runbook-delete-ask")).toHaveCount(0);
    await page.getByTestId("runbook-save").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("runbooks-note")).toBeFocused();
    await page.getByTestId("runbook-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(deploy.getByTestId("runbook-open")).toBeFocused();
    expect(await sideways(page)).toBe(0);

    // History: approve and revert remove or disable their button, so focus goes to the note.
    await tab("runbooks").focus();
    await page.keyboard.press("End");
    await expect(tab("history")).toHaveAttribute("aria-selected", "true");
    const held = page.locator('[data-testid="held-proposal"][data-id="prop-instructions"]');
    await held.locator("summary").focus();
    await page.keyboard.press("Enter");
    await held.getByTestId("held-proposal-approve").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("profile-history-note")).toBeFocused();
    const v3 = page.locator('[data-testid="profile-version"][data-v="3"]');
    await v3.locator("summary").focus();
    await page.keyboard.press("Enter");
    await v3.getByTestId("profile-revert").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("profile-history-note")).toBeFocused();
    expect(await sideways(page)).toBe(0);
  });
}
