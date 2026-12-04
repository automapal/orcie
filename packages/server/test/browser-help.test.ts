import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserHelp } from "../src/domain/browser-state.js";
import { createToolGate, BROWSER_HELP_WAIT_S } from "../src/domain/tool-gate.js";
import { createToolHandlers } from "../src/domain/agent-tools.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";

// B4: request_browser_help (contract ca8cd07). The agent asks, the owner is told once, the call waits for the hand-back, and
// the owner's note is the result. Refused in a tainted turn and for an agent without its browser.

function sidecar() {
  const s = { holder: "agent" as "agent" | "human", pending: false, reason: null as string | null, note: null as string | null, cmds: [] as string[], waits: 0, onWait: (): void => undefined };
  const control = async (_id: string, c: Record<string, unknown>) => {
    s.cmds.push(String(c["cmd"]));
    const view = () => ({ holder: s.holder, since: 1, pending: s.pending, reason: s.reason, note: s.note });
    switch (c["cmd"]) {
      case "state": return { running: true, control: view(), session: 1 };
      case "request": s.pending = true; s.reason = String(c["reason"]); s.note = null; return view();
      case "wait": s.waits++; s.onWait(); return view();
    }
    return undefined;
  };
  return { s, control };
}
const ctx = { agentId: "ada", conversationId: "dm-ada", tainted: false };

describe("request_browser_help (B4)", () => {
  it("tells the owner once, waits, and returns the owner's note when control comes back", async () => {
    const { s, control } = sidecar();
    const told: string[] = []; const audits: string[] = [];
    const help = createBrowserHelp({ hasBrowser: () => true, control, tellOwner: (_a, c, t) => { told.push(`${c}: ${t}`); }, audit: (a) => audits.push(a), noteState: () => undefined });
    // The owner hasn't come yet: told once, asked to call again.
    expect(await help(ctx, "Please solve the CAPTCHA\non the login page")).toMatch(/hasn't answered yet.*call/i);
    expect(told).toEqual(["dm-ada: I need your help in my browser: Please solve the CAPTCHA on the login page\nOpen my browser and take control, then hand it back when you're done."]);
    // The owner takes control: still waiting, not told again.
    s.holder = "human"; s.pending = false;
    expect(await help(ctx, "Please solve the CAPTCHA")).toMatch(/taken control.*don't use the browser/i);
    expect(told).toHaveLength(1);
    // The owner hands back with a note while the agent waits.
    s.onWait = () => { s.holder = "agent"; s.note = "Done, you're signed in."; };
    expect(await help(ctx, "Please solve the CAPTCHA")).toBe("The owner handed your browser back. Their note:\nDone, you're signed in.");
    expect(told).toHaveLength(1);
    expect(audits).toEqual(["ada"]);
    const waitCmd = s.cmds.filter((c) => c === "wait").length;
    expect(waitCmd).toBe(3);
  });

  it("refuses an agent without its browser, and says so when the sidecar doesn't answer", async () => {
    const off = createBrowserHelp({ hasBrowser: () => false, control: async () => ({}), tellOwner: () => undefined, audit: () => undefined, noteState: () => undefined });
    await expect(off(ctx, "x")).rejects.toThrow("you have no browser");
    const down = createBrowserHelp({ hasBrowser: () => true, control: async () => undefined, tellOwner: () => undefined, audit: () => undefined, noteState: () => undefined });
    await expect(down(ctx, "x")).rejects.toThrow(/isn't answering/);
  });
});

let dir = ""; let audit: ReturnType<typeof openSqliteAudit>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-help-")); audit = openSqliteAudit(dir, "w"); });
afterEach(() => { audit.close(); rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); });

describe("request_browser_help through the gate", () => {
  const clock = { now: () => new Date(Date.UTC(2026, 11, 4)) };
  it("is refused while the turn is tainted, before the browser is asked", async () => {
    let asked = 0;
    const handlers = createToolHandlers({} as never, clock, undefined, undefined, undefined, async () => { asked++; return "ok"; });
    const gate = createToolGate({ clock, audit }).begin({ ...ctx, tainted: true });
    await expect(gate.wrap(handlers({ ...ctx, tainted: true }))("request_browser_help", { reason: "captcha" })).rejects.toThrow(/untrusted input/);
    // Even past the gate, the handler refuses it (defence in depth).
    await expect(handlers({ ...ctx, tainted: true })("request_browser_help", { reason: "captcha" })).rejects.toThrow(/untrusted input/);
    expect(asked).toBe(0);
  });
  it("checks its arguments and may wait longer than other tools (up to BROWSER_HELP_WAIT_S + 10 s)", async () => {
    const handlers = createToolHandlers({} as never, clock, undefined, undefined, undefined, async () => "back");
    const h = handlers(ctx);
    await expect(h("request_browser_help", {})).rejects.toThrow(/reason/);
    await expect(h("request_browser_help", { reason: "x".repeat(501) })).rejects.toThrow(/reason/);
    await expect(h("request_browser_help", { reason: "x", extra: 1 })).rejects.toThrow(/unexpected/);
    vi.useFakeTimers();
    const slow = async () => new Promise<string>((r) => setTimeout(() => r("back"), (BROWSER_HELP_WAIT_S + 5) * 1000));
    const g = createToolGate({ clock, audit }).begin(ctx).wrap(slow);
    const p = g("request_browser_help", { reason: "x" });
    await vi.advanceTimersByTimeAsync((BROWSER_HELP_WAIT_S + 5) * 1000);
    await expect(p).resolves.toBe("back");
    const q = createToolGate({ clock, audit }).begin(ctx).wrap(slow)("recall", { query: "x" });
    const caught = q.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await caught).toBe("tool timed out");
  });
});
