// #208 acceptance audit [automapal-orcie-fe]: a per-agent Stop in the activity status bar (owner #208, with the commander's
// additions: no confirm, the row clears after "Stopping…", 1280 and 390, a unit test for the per-row Stop). One test per
// criterion; the server half (one agent stops in a room, the other keeps working; owner only) is
// packages/server/test/rooms/d208-audit.test.ts. No gaps found: every criterion below holds on main.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityRow, type WorkingAgent } from "../../src/ActivityRow";
import { setLocale } from "../../src/i18n";

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const app = src("apps/web/src/App.tsx");
const agent = (id: string): WorkingAgent => ({ agentId: id, name: id, calls: [] });
const [ada, bo, cy] = [agent("ada"), agent("bo"), agent("cy")];
const lineOf = (name: string) => screen.getByText(name, { selector: ".who" }).closest(".activity-agent") as HTMLElement;
const stopOf = (name: string) => within(lineOf(name)).getByTestId("activity-stop");

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.restoreAllMocks(); });

describe("#208 audit: per-agent Stop in the activity status bar", () => {
  it("1. each working agent in the status bar has its own Stop, on its own line", () => {
    render(<ActivityRow working={[ada, bo, cy]} onStop={vi.fn(async () => undefined)} />);
    expect(within(screen.getByTestId("activity-row")).getAllByTestId("activity-stop")).toHaveLength(3);
    for (const n of ["ada", "bo", "cy"]) {
      expect(within(lineOf(n)).getAllByTestId("activity-stop")).toHaveLength(1);
      expect(stopOf(n)).toHaveAccessibleName(`Stop ${n}`);
    }
  });

  it("2. Stop calls api.stopAgent for that agent only, with no confirm, and reads Stopping… (en and zh-CN)", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const onStop = vi.fn(async () => undefined);
    render(<ActivityRow working={[ada, bo]} onStop={onStop} />);
    await act(async () => { fireEvent.click(stopOf("bo")); });
    expect(onStop.mock.calls).toEqual([["bo"]]);
    expect(confirm).not.toHaveBeenCalled();
    expect(stopOf("bo")).toHaveTextContent(/^Stopping…$/);
    expect(stopOf("bo")).toHaveAttribute("aria-disabled", "true");
    await act(async () => { fireEvent.click(stopOf("bo")); });
    expect(onStop).toHaveBeenCalledTimes(1); // a second click while stopping sends nothing
    // App wires it to the one-agent route: stopOne → api.stopAgent(agentId) → POST /api/agents/:id/stop.
    expect(app).toMatch(/async function stopOne\(agentId: string\) \{\n\s*try \{ await api\.stopAgent\(agentId\); \}/);
    expect(src("apps/web/src/api.ts")).toMatch(/async stopAgent\(agentId: string\)[^\n]*\n[^\n]*"POST", `\/api\/agents\/\$\{Api\.id\(agentId\)\}\/stop`/);
    const zh = JSON.parse(src("apps/web/src/i18n/zh-CN.json")) as Record<string, string>;
    act(() => setLocale("zh-CN"));
    expect(stopOf("bo")).toHaveTextContent(zh["header.stopping"]!);
    expect(stopOf("ada")).toHaveTextContent(zh["header.stop"]!);
  });

  it("3. the other agents keep working: their line stays, with a Stop that is still live", async () => {
    const onStop = vi.fn(async () => undefined);
    render(<ActivityRow working={[ada, bo, cy]} onStop={onStop} />);
    await act(async () => { fireEvent.click(stopOf("bo")); });
    for (const n of ["ada", "cy"]) {
      expect(stopOf(n)).toHaveTextContent(/^Stop$/);
      expect(stopOf(n)).not.toHaveAttribute("aria-disabled");
    }
    await act(async () => { fireEvent.click(stopOf("ada")); });
    expect(onStop.mock.calls).toEqual([["bo"], ["ada"]]);
    // The per-row stop is not the header's stop-all: stopOne touches no other agent.
    const one = app.slice(app.indexOf("async function stopOne("), app.indexOf("async function stopOne(") + 250);
    expect(one).not.toMatch(/stopWorking|workingHere|workingAgents/);
  });

  it("4. the row clears after Stopping…: the agent's line goes when it stops working, and its next turn gets a fresh Stop", async () => {
    const onStop = vi.fn(async () => undefined);
    const { rerender } = render(<ActivityRow working={[ada, bo]} onStop={onStop} />);
    await act(async () => { fireEvent.click(stopOf("bo")); });
    rerender(<ActivityRow working={[ada]} onStop={onStop} />);
    expect(screen.queryByText("bo", { selector: ".who" })).toBeNull();
    rerender(<ActivityRow working={[]} onStop={onStop} />);
    expect(screen.queryByTestId("activity-row")).toBeNull();
    expect(screen.getByTestId("activity-live")).toBeEmptyDOMElement();
    rerender(<ActivityRow working={[bo]} onStop={onStop} />);
    await act(async () => {});
    expect(stopOf("bo")).toHaveTextContent(/^Stop$/);
  });

  it("5. a stop that fails can be tried again", async () => {
    const onStop = vi.fn(async () => { throw new Error("offline"); });
    render(<ActivityRow working={[bo]} onStop={onStop} />);
    await act(async () => { fireEvent.click(stopOf("bo")); });
    expect(stopOf("bo")).toHaveTextContent(/^Stop$/);
    await act(async () => { fireEvent.click(stopOf("bo")); });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("6. owner only: no Stop without onStop, and App passes it to the owner only", () => {
    render(<ActivityRow working={[ada, bo]} />);
    expect(screen.queryByTestId("activity-stop")).toBeNull();
    expect(app).toMatch(/<ActivityRow working=\{workingAgents\} onStop=\{isOwner \? stopOne : undefined\} \/>/);
  });

  it("7. rooms and DMs: one status bar for whichever conversation is open, fed by that conversation's working agents", () => {
    expect(app.match(/<ActivityRow /g)).toHaveLength(1);
    const line = app.split("\n").find((l) => l.includes("<ActivityRow "))!;
    expect(line).not.toMatch(/kind/);
    // Working agents come from the open conversation (typing plus status), with no room or DM condition.
    expect(app).toMatch(/const workingAgents = workingNow\.map\(/);
    expect(app).toMatch(/const statusHere = workingByStatus\(agentsLive as readonly StatusAgent\[\], selectedId\);/);
  });

  it("8. tests: a unit test for the per-row Stop, and e2e screenshots at 1280 and 390 in light and dark", () => {
    expect(src("apps/web/test/chat/activity-stop.test.tsx")).toMatch(/stops that agent only/);
    const e2e = src("packages/e2e/tests/ui-live.spec.ts");
    expect(e2e).toMatch(/\{ name: "desktop", width: 1280, height: 800 \}, \{ name: "phone", width: 390, height: 844 \}\]\) \{\n  test\(`\$\{vp\.name\} \$\{vp\.width\}px: Stop on the agent's line/);
    expect(e2e).toMatch(/for \(const scheme of \["light", "dark"\] as const\)/);
    expect(e2e).toMatch(/row\.screenshot\(\{ path: test\.info\(\)\.outputPath\(`activity-stop-\$\{vp\.width\}-\$\{scheme\}\.png`\) \}\)/);
    expect(e2e).toMatch(/page\.on\("dialog", \(d\) => \{ throw new Error\(`no confirm expected/);
  });

  it("9. the test id activity-stop is listed in docs/spec/08 §1.2", () => {
    expect(src("docs/spec/08-clients-web-and-mobile.md")).toMatch(/`activity-stop`/);
  });
});
