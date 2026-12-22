import { expect, test, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #576 autonomous mode web slice: owner profile tabs for runbooks (view/edit/delete) and history/revert with held
// self-edit proposals (approve/reject), at 1280 and 390 in English and 简体中文. The server slice may lag the web branch, so
// the self-edit routes are answered here with the contract's shapes; real auth, the profile page and the menu are the app's.

const ISO = "2026-12-18T10:00:00Z";
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

type Version = { v: number; at: string; by: "agent" | "owner"; field?: "instructions" | "skills"; runbook?: string; from: string | null; to: string | null; revertOf?: number };
type Proposal = { id: string; agentId: string; createdAt: string; reason: "member_input" | "tainted"; state: "held" | "approved" | "rejected"; field?: "instructions" | "skills"; runbook?: string; from: string | null; to: string | null; decidedAt?: string };
type Runbook = { name: string; text: string; updatedAt: string };

for (const [locale, width, height] of [["en", 1280, 800], ["en", 390, 844], ["zh-CN", 1280, 800], ["zh-CN", 390, 844]] as const) {
  test(`autonomous runbooks and history at ${locale} ${width}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height });
    if (locale === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const all = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    const echo = all.agents.find((a) => a.id === "echo")!;
    const agentId = echo.id;
    const prefix = `/api/agents/${agentId}`;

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
    let lastRunbookPut: unknown, lastRunbookDeleted: string | undefined, lastRevert: unknown;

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
        lastRevert = body;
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
          lastRunbookPut = { name, text };
          return json(route, { name, text, bytes: bytes(text), updatedAt: r.updatedAt });
        }
        if (method === "DELETE") {
          delete runbooks[name];
          lastRunbookDeleted = name;
          return json(route, { ok: true });
        }
      }
      return route.fallback();
    });

    await page.goto(`/c/${echo.dmId}`);
    await page.getByTestId("edit-profile").click();
    const form = page.getByTestId("profile-form");
    await expect(form).toBeVisible();
    await expect(page.getByTestId("profile-tab-profile")).toHaveAttribute("aria-selected", "true");
    if (locale === "zh-CN") {
      await expect(page.getByTestId("profile-tab-runbooks")).toHaveText("运行手册");
      await expect(page.getByTestId("profile-tab-history")).toHaveText("历史");
    } else {
      await expect(page.getByTestId("profile-tab-runbooks")).toHaveText("Runbooks");
      await expect(page.getByTestId("profile-tab-history")).toHaveText("History");
    }

    // Runbooks: list, open and edit, create, delete; no sideways scroll.
    await page.getByTestId("profile-tab-runbooks").click();
    await expect(page.getByTestId("runbooks-panel")).toBeVisible();
    await expect(page.getByTestId("runbook-row")).toHaveCount(2);
    await page.locator('[data-testid="runbook-row"][data-name="deploy"] [data-testid="runbook-open"]').click();
    await expect(page.getByTestId("runbook-text")).toHaveValue("# Deploy\nRun tests.");
    await expect(page.getByTestId("runbook-bytes")).toContainText("/ 8192");
    await page.getByTestId("runbook-text").fill("# Deploy\nRun tests twice.");
    await page.getByTestId("runbook-save").click();
    await expect(page.getByTestId("runbooks-note")).toBeVisible();
    expect(lastRunbookPut).toEqual({ name: "deploy", text: "# Deploy\nRun tests twice." });

    await page.getByTestId("runbook-new").click();
    await page.getByTestId("runbook-name").fill("release");
    await page.getByTestId("runbook-text").fill("Tag, then publish.");
    await page.getByTestId("runbook-save").click();
    await expect(page.locator('[data-testid="runbook-row"][data-name="release"]')).toBeVisible();
    await page.getByTestId("runbook-delete").click();
    await expect(page.getByTestId("runbook-delete-ask")).toBeVisible();
    await page.getByTestId("runbook-delete-confirm").click();
    await expect(page.locator('[data-testid="runbook-row"][data-name="release"]')).toHaveCount(0);
    expect(lastRunbookDeleted).toBe("release");
    if (locale === "zh-CN") {
      const text = await page.getByTestId("runbooks-panel").innerText();
      for (const word of ["Runbooks", "New runbook", "Save", "Delete", "Updated"]) expect(text).not.toContain(word);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`f576-${locale}-${width}-runbooks.png`), fullPage: true });

    // History and held proposals: approve, reject, revert.
    await page.getByTestId("profile-tab-history").click();
    await expect(page.getByTestId("profile-history")).toBeVisible();
    await expect(page.getByTestId("profile-version")).toHaveCount(3);
    await expect(page.getByTestId("held-proposal")).toHaveCount(2);
    await page.locator('[data-testid="held-proposal"][data-id="prop-instructions"] summary').click();
    await expect(page.locator('[data-testid="held-proposal"][data-id="prop-instructions"] [data-testid="held-proposal-to"]')).toHaveText("Write with care.");
    await page.locator('[data-testid="held-proposal"][data-id="prop-instructions"] [data-testid="held-proposal-approve"]').click();
    await expect(page.getByTestId("profile-version")).toHaveCount(4);
    await expect(page.getByTestId("held-proposal")).toHaveCount(1);
    await expect(page.getByTestId("profile-history-note")).toBeVisible();
    await page.getByTestId("held-proposal-reject").click();
    await expect(page.getByTestId("held-proposals-empty")).toBeVisible();
    await page.locator('[data-testid="profile-version"][data-v="3"] summary').click();
    await expect(page.locator('[data-testid="profile-version"][data-v="3"] [data-testid="profile-version-from"]')).toHaveText("Write plainly.");
    await page.locator('[data-testid="profile-version"][data-v="3"] [data-testid="profile-revert"]').click();
    await expect(page.getByTestId("profile-version")).toHaveCount(5);
    expect(lastRevert).toEqual({ v: 3 });
    await expect(page.getByTestId("profile-history-note")).toBeVisible();
    if (locale === "zh-CN") {
      const text = await page.getByTestId("profile-history").innerText();
      for (const word of ["History", "Held edits", "Approve", "Reject", "Revert", "Version "]) expect(text).not.toContain(word);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`f576-${locale}-${width}-history.png`), fullPage: true });
  });
}
