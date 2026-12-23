import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QuickSwitcher, rankItems, type SwitchItem } from "../../src/QuickSwitcher";

const item = (key: string, label: string, kind: SwitchItem["kind"] = "agent", sub?: string): SwitchItem => ({ key, kind, label, sub, run: vi.fn() });

describe("quick switcher (U9)", () => {
  it("ranks names that start with the text first, then anything containing it, as plain text", () => {
    const items = [item("a", "Ada"), item("b", "Nadia", "agent", "Writer"), item("c", "design", "room"), item("d", "x(y", "room")];
    expect(rankItems(items, "ad").map((i) => i.label)).toEqual(["Ada", "Nadia"]);
    expect(rankItems(items, "writer").map((i) => i.label)).toEqual(["Nadia"]);
    expect(rankItems(items, "(").map((i) => i.label)).toEqual(["x(y"]);
  });
  it("is keyboard first: type, arrows, Enter opens and closes; Escape closes", () => {
    const items = [item("a", "Ada"), item("b", "Bo"), item("c", "Cal")];
    const onClose = vi.fn();
    render(<QuickSwitcher items={items} onClose={onClose} />);
    const box = screen.getByTestId("quick-switch-input");
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(items[1]!.run).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.change(box, { target: { value: "ca" } });
    expect(screen.getAllByTestId("quick-switch-option").map((o) => o.textContent)).toEqual([expect.stringContaining("Cal")]);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it("shows names as text and says when nothing matches", () => {
    render(<QuickSwitcher items={[item("a", "<b>x</b>")]} onClose={() => undefined} />);
    expect(document.querySelector(".qs-list b")).toBeNull();
    fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "zzz" } });
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });
});

describe("quick switcher order (U9 review)", () => {
  it("puts any name match above a match on the role line", () => {
    const items = [item("a", "Writer", "agent", "Second role"), item("b", "Deco"), item("c", "Echo")];
    expect(rankItems(items, "ec").map((i) => i.label)).toEqual(["Echo", "Deco", "Writer"]);
  });
});
