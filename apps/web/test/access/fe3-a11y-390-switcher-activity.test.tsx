// Lead #390 [automapal-orcie-fe-3]: a11y pass on the quick switcher (Ctrl+K) and the live activity row, in en and zh-CN.
// QuickSwitcher: a named combobox and listbox; aria-activedescendant follows the arrow keys and always points at a shown option;
// the result count is read from the status; Escape closes only the switcher; keys an IME is composing with are left to it;
// focus goes back where it was on close. ActivityRow: a line reads who, what, then the count and time; Stop and each call's
// "Input and output" name the agent or call they act on; a stop on its way is aria-disabled and keeps focus.
// Test ids: fe3-390-* (spec 08).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickSwitcher, type SwitchItem } from "../../src/QuickSwitcher";
import { ActivityRow, type WorkingAgent } from "../../src/ActivityRow";
import { DetailLoader } from "../../src/CallDetail";
import { activityToolName } from "../../src/activityText";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const LOCALES = ["en", "zh-CN"] as const;
const item = (key: string, label: string): SwitchItem => ({ key, kind: "agent", label, run: vi.fn() });
const box = () => screen.getByTestId("quick-switch-input");
const activeOption = () => {
  const id = box().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
};

describe.each(LOCALES)("QuickSwitcher a11y (#390), %s", (loc) => {
  it("fe3-390-qs-names: the combobox and its listbox are both named", () => {
    act(() => setLocale(loc));
    render(<QuickSwitcher items={[item("a", "Ada")]} onClose={() => undefined} />);
    expect(screen.getByRole("combobox", { name: t("qs.placeholder") })).toBe(box());
    const list = screen.getByRole("listbox", { name: t("qs.results") });
    expect(box()).toHaveAttribute("aria-controls", list.id);
  });

  it("fe3-390-qs-active: aria-activedescendant follows the arrows and stays on a shown option when the list shrinks", () => {
    act(() => setLocale(loc));
    const items = [item("a", "Ada"), item("b", "Bo"), item("c", "Cal")];
    const { rerender } = render(<QuickSwitcher items={items} onClose={() => undefined} />);
    expect(activeOption()).toHaveTextContent("Ada");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(activeOption()).toHaveTextContent("Cal");
    expect(activeOption()).toHaveAttribute("aria-selected", "true");
    rerender(<QuickSwitcher items={items.slice(0, 1)} onClose={() => undefined} />);
    expect(activeOption()).toHaveTextContent("Ada");
    expect(activeOption()).toHaveAttribute("role", "option");
  });

  it("fe3-390-qs-count: the number of results is read from the status as the query narrows", () => {
    act(() => setLocale(loc));
    render(<QuickSwitcher items={[item("a", "Ada"), item("b", "Adam"), item("c", "Bo")]} onClose={() => undefined} />);
    const status = screen.getByTestId("quick-switch-status");
    expect(status).toHaveAttribute("role", "status");
    fireEvent.change(box(), { target: { value: "ad" } });
    expect(status).toHaveTextContent(t("qs.count", { count: 2 }));
    fireEvent.change(box(), { target: { value: "zz" } });
    expect(status).toHaveTextContent(t("qs.none", { query: "zz" }));
  });

  it("fe3-390-qs-escape: Escape closes the switcher only; nothing behind it also closes", () => {
    act(() => setLocale(loc));
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    const onClose = vi.fn();
    render(<QuickSwitcher items={[item("a", "Ada")]} onClose={onClose} />);
    fireEvent.keyDown(box(), { key: "Escape" });
    document.removeEventListener("keydown", behind);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
  });

  it("fe3-390-qs-ime: Enter, Escape and the arrows during IME composition are the IME's", async () => {
    act(() => setLocale(loc));
    const items = [item("a", "Ada"), item("b", "Bo")];
    const onClose = vi.fn();
    render(<QuickSwitcher items={items} onClose={onClose} />);
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Escape", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    fireEvent.compositionStart(box());
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(items[0]!.run).not.toHaveBeenCalled();
    expect(activeOption()).toHaveTextContent("Ada");
    fireEvent.compositionEnd(box());
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(items[0]!.run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("fe3-390-qs-return: closing puts focus back on what opened it", async () => {
    act(() => setLocale(loc));
    // jsdom has no layout; the return only goes to an element that is shown.
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const { rerender } = render(<><button type="button" data-testid="opener">open</button></>);
    const opener = screen.getByTestId("opener");
    opener.focus();
    rerender(<><button type="button" data-testid="opener">open</button><QuickSwitcher items={[item("a", "Ada")]} onClose={() => undefined} /></>);
    expect(document.activeElement).toBe(box());
    rerender(<><button type="button" data-testid="opener">open</button></>);
    await waitFor(() => expect(document.activeElement).toBe(opener));
    rects.mockRestore();
  });
});

const now = new Date().toISOString();
const ada: WorkingAgent = { agentId: "ada", name: "ada", calls: [] };
const bo: WorkingAgent = { agentId: "bo", name: "bo", calls: [
  { id: "c1", tool: "web_search", summary: "otters", startedAt: now, endedAt: now, done: true, ok: true, hasDetail: true },
  { id: "c2", tool: "read_image", summary: "map.png", startedAt: now, endedAt: now, done: true, ok: true, hasDetail: true },
] };
const agentOf = (name: string) => screen.getByText(name, { selector: ".who" }).closest(".activity-agent") as HTMLElement;

describe.each(LOCALES)("ActivityRow a11y (#390), %s", (loc) => {
  it("fe3-390-act-order: a line reads the agent, then what it is doing, then the calls and the time", async () => {
    act(() => setLocale(loc));
    render(<ActivityRow working={[ada, bo]} />);
    await act(async () => {});
    const toggle = within(agentOf("bo")).getByTestId("activity-toggle");
    const name = (toggle.textContent ?? "").replace(/\s+/g, " ");
    expect(name.startsWith("bo ")).toBe(true);
    const what = name.indexOf(t("activityRow.thinking"));
    expect(what).toBeGreaterThan(0);
    // The count comes after what it is doing, as its own word.
    expect(name.indexOf(`${t("activityRow.thinking")} ${t("activityRow.calls", { count: 2 })}`)).toBe(what);
    // No "Working" ahead of the agent's name: the status dot is decorative here.
    expect(within(toggle).queryByRole("img")).toBeNull();
    expect(within(agentOf("ada")).getByText(t("activityRow.thinking")).closest(".activity-toggle")?.textContent).toBe(`ada ${t("activityRow.thinking")}`);
  });

  it("fe3-390-act-stop: Stop names its agent, and while stopping is aria-disabled, keeps focus and stops once", async () => {
    act(() => setLocale(loc));
    let done!: () => void;
    const onStop = vi.fn(() => new Promise<void>((r) => { done = r; }));
    render(<ActivityRow working={[ada, bo]} onStop={onStop} />);
    await act(async () => {});
    const stop = within(agentOf("ada")).getByTestId("activity-stop");
    expect(stop).toHaveAccessibleName(t("activityRow.stopAgent", { verb: t("header.stop"), name: "ada" }));
    stop.focus();
    await act(async () => { fireEvent.click(stop); });
    expect(stop).toHaveAttribute("aria-disabled", "true");
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    expect(stop).toHaveAccessibleName(t("activityRow.stopAgent", { verb: t("header.stopping"), name: "ada" }));
    expect(stop.textContent && stop.getAttribute("aria-label")?.includes(stop.textContent)).toBe(true);
    expect(document.activeElement).toBe(stop);
    await act(async () => { fireEvent.click(stop); });
    expect(onStop).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
  });

  it("fe3-390-act-detail: each call's Input and output button is described by the call it opens", async () => {
    act(() => setLocale(loc));
    render(<DetailLoader.Provider value={async () => undefined}><ActivityRow working={[bo]} /></DetailLoader.Provider>);
    await act(async () => {});
    const toggles = screen.getAllByTestId("call-detail-toggle");
    expect(toggles).toHaveLength(2);
    const tools = [activityToolName("web_search"), activityToolName("read_image")];
    toggles.forEach((b, i) => {
      const ids = (b.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      expect(ids.length).toBeGreaterThan(0);
      const text = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
      expect(text).toContain(tools[i]);
      expect(text).toContain(i === 0 ? "otters" : "map.png");
    });
  });
});
