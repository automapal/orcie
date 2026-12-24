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

describe("quick switcher a11y pass", () => {
  it("gives the field a name and description, and is expanded only while there are options", () => {
    render(<QuickSwitcher items={[item("a", "Ada")]} onClose={() => undefined} />);
    const box = screen.getByRole("combobox", { name: "Jump to a room, agent, person or page" });
    expect(box).toHaveAttribute("aria-describedby", "quick-switch-help");
    expect(document.getElementById("quick-switch-help")).not.toBeNull();
    expect(box).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(box).not.toHaveAttribute("aria-activedescendant");
  });
  it("keeps only options inside the listbox; nothing-matches and the count are spoken from a status line", () => {
    render(<QuickSwitcher items={[item("a", "Ada"), item("b", "Adele")]} onClose={() => undefined} />);
    const box = screen.getByTestId("quick-switch-input");
    const status = screen.getByRole("status");
    fireEvent.change(box, { target: { value: "ad" } });
    expect(status).toHaveTextContent("2 results");
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(status).toHaveTextContent(/Nothing matches/);
    const list = screen.getByRole("listbox");
    expect([...list.children].every((c) => c.getAttribute("role") === "option")).toBe(true);
  });
  it("shows searching in the status line, not in the listbox", async () => {
    vi.useFakeTimers();
    try {
      render(<QuickSwitcher items={[item("a", "Ada")]} onClose={() => undefined} searchMessages={() => new Promise(() => undefined)} />);
      fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "ad" } });
      const searching = screen.getByTestId("quick-switch-searching");
      expect(screen.getByRole("status")).toContainElement(searching);
      expect(screen.getByRole("listbox")).not.toContainElement(searching);
    } finally { vi.useRealTimers(); }
  });
});

describe("quick switcher focus after choosing (a11y pass)", () => {
  it("puts focus on the opened chat's message box when the opener is gone, not on the page", () => {
    vi.useFakeTimers();
    try {
      const main = document.createElement("main");
      main.innerHTML = '<textarea class="mbox-input"></textarea>';
      document.body.appendChild(main);
      // The phone's sidebar opener: still in the page but hidden (no boxes) once a result opens. jsdom gives every element
      // no boxes, so only the message box is stubbed as shown.
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      opener.focus();
      const box = main.querySelector<HTMLElement>(".mbox-input")!;
      vi.spyOn(box, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      const { rerender } = render(<QuickSwitcher items={[item("a", "Ada")]} onClose={() => undefined} />);
      fireEvent.keyDown(screen.getByTestId("quick-switch-input"), { key: "Enter" });
      rerender(<></>);
      vi.runAllTimers();
      expect(document.activeElement).toBe(main.querySelector(".mbox-input"));
      main.remove(); opener.remove();
    } finally { vi.useRealTimers(); }
  });
});
