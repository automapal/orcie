// Picker a11y [automapal-orcie-fe]: AgentPicker and GrantsPicker by keyboard. A busy picker keeps focus (aria-disabled, not
// disabled) and a second Enter can't send twice; the arrows move between the boxes, and in the filter box (a combobox) they move
// the highlighted row named by aria-activedescendant; Escape closes only the picker and focus goes back to its opener.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentPicker, FILTER_FROM, type PickableAgent } from "../../src/AgentPicker";
import { GrantsPicker, useGrants } from "../../src/GrantsPicker";
import { MirrorControls } from "../../src/MirrorBar";
import { RoomControls, usePopover } from "../../src/RoomControls";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

const few: PickableAgent[] = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }, { id: "a3", name: "Dev", status: "idle" }];
const many: PickableAgent[] = Array.from({ length: FILTER_FROM + 2 }, (_, i) => ({ id: `m${i}`, name: `Agent ${i}`, status: "idle" }));
const boxes = () => screen.getAllByTestId("pick") as HTMLInputElement[];
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

describe("AgentPicker while busy", () => {
  it("a second click or Enter before the parent re-renders sends once", () => {
    const onToggle = vi.fn();
    render(<AgentPicker agents={few} checked={() => false} onToggle={onToggle} testId="pick" idPrefix="p" />);
    fireEvent.click(box("Scout"));
    fireEvent.click(box("Scout"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith("a1");
  });

  it("busy boxes stay focusable (aria-disabled, not disabled), ignore clicks, and work again once idle", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<AgentPicker agents={few} checked={() => false} onToggle={onToggle} disabled testId="pick" idPrefix="p" />);
    const b = box("Mina");
    expect(b).not.toHaveAttribute("disabled");
    expect(b).toHaveAttribute("aria-disabled", "true");
    b.focus();
    fireEvent.click(b);
    expect(onToggle).not.toHaveBeenCalled();
    expect(b.checked).toBe(false);
    expect(document.activeElement).toBe(b);
    rerender(<AgentPicker agents={few} checked={() => false} onToggle={onToggle} testId="pick" idPrefix="p" />);
    expect(box("Mina")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(box("Mina"));
    expect(onToggle).toHaveBeenCalledWith("a2");
  });

  it("a parent that goes busy and back lets the next change through", () => {
    function Parent({ onToggle }: { onToggle: (id: string) => void }) {
      const [busy, setBusy] = useState(false);
      return <><AgentPicker agents={few} checked={() => false} disabled={busy} testId="pick" idPrefix="p" onToggle={(id) => { setBusy(true); onToggle(id); }} />
        <button type="button" onClick={() => setBusy(false)}>done</button></>;
    }
    const onToggle = vi.fn();
    render(<Parent onToggle={onToggle} />);
    fireEvent.click(box("Scout"));
    fireEvent.click(box("Scout"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("done"));
    fireEvent.click(box("Dev"));
    expect(onToggle).toHaveBeenLastCalledWith("a3");
    expect(onToggle).toHaveBeenCalledTimes(2);
  });
});

describe("AgentPicker arrows", () => {
  it("ArrowDown, ArrowUp, Home and End move focus between the boxes", () => {
    render(<AgentPicker agents={few} checked={() => false} onToggle={vi.fn()} testId="pick" idPrefix="p" />);
    const [a, b, c] = boxes();
    a!.focus();
    fireEvent.keyDown(a!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(b);
    fireEvent.keyDown(b!, { key: "End" });
    expect(document.activeElement).toBe(c);
    fireEvent.keyDown(c!, { key: "ArrowDown" }); // no wrap
    expect(document.activeElement).toBe(c);
    fireEvent.keyDown(c!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(b);
    fireEvent.keyDown(b!, { key: "Home" });
    expect(document.activeElement).toBe(a);
  });

  it("the filter is a combobox: arrows move aria-activedescendant over the shown rows and Enter ticks it, without a form submit", () => {
    const onToggle = vi.fn();
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(<form onSubmit={onSubmit}><AgentPicker agents={many} checked={() => false} onToggle={onToggle} testId="pick" idPrefix="p" /></form>);
    const filter = screen.getByTestId("p-filter");
    expect(filter).toHaveAttribute("role", "combobox");
    const list = document.getElementById(filter.getAttribute("aria-controls")!);
    expect(list?.tagName).toBe("UL");
    expect(filter).not.toHaveAttribute("aria-activedescendant");
    filter.focus();
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    expect(filter.getAttribute("aria-activedescendant")).toBe(boxes()[0]!.id);
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    expect(filter.getAttribute("aria-activedescendant")).toBe(boxes()[1]!.id);
    expect(boxes()[1]!.closest("label")).toHaveClass("is-active");
    expect(document.activeElement).toBe(filter); // focus stays in the box; the row is only highlighted
    fireEvent.keyDown(filter, { key: "Enter" });
    expect(onToggle).toHaveBeenCalledWith("m1");
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(filter, { target: { value: "Agent 7" } });
    expect(filter).not.toHaveAttribute("aria-activedescendant"); // the highlighted row went out of view
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    expect(filter.getAttribute("aria-activedescendant")).toBe(boxes()[0]!.id);
    expect(boxes()).toHaveLength(1);
  });

  it("Escape calls onClose and goes no further", () => {
    const onClose = vi.fn();
    const outer = vi.fn();
    render(<div onKeyDown={outer}><AgentPicker agents={few} checked={() => false} onToggle={vi.fn()} testId="pick" idPrefix="p" onClose={onClose} /></div>);
    fireEvent.keyDown(boxes()[0]!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("Escape closes only the picker, focus back on the opener", () => {
  it("usePopover leaves an Escape something inside already used", () => {
    function Pop() {
      const p = usePopover();
      return <div ref={p.box}><button type="button" onClick={() => p.setOpen(true)}>open</button>
        {p.open ? <input data-testid="inner" onKeyDown={(e) => { if (e.key === "Escape") e.preventDefault(); }} /> : null}</div>;
    }
    render(<Pop />);
    fireEvent.click(screen.getByText("open"));
    fireEvent.keyDown(screen.getByTestId("inner"), { key: "Escape" });
    expect(screen.queryByTestId("inner")).not.toBeNull();
  });

  it("room Agents: Escape on a box closes the list and focus goes back to the Agents button", async () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); // jsdom lays nothing out
    const agents = few.map((a) => ({ ...a }));
    render(<RoomControls title="Launch" memberIds={[]} agents={agents} onAdd={vi.fn(async () => {})} onRemove={vi.fn(async () => {})} onUpdate={vi.fn(async () => {})} />);
    const opener = screen.getByTestId("room-agents");
    opener.focus();
    fireEvent.click(opener);
    const b = screen.getAllByTestId("room-agent-toggle")[0]!;
    b.focus();
    fireEvent.keyDown(b, { key: "Escape" });
    expect(screen.queryByTestId("room-agents-menu")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("mirror: Escape in the picker closes the picker only, focus on Add my agent", () => {
    render(<MirrorControls mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={few} onAdd={vi.fn(async () => {})} onRemove={vi.fn(async () => {})} onLeave={vi.fn(async () => {})} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    fireEvent.click(screen.getByTestId("mirror-menu-agents"));
    fireEvent.click(screen.getByTestId("mirror-add"));
    const b = screen.getAllByTestId("mirror-pick")[0]!;
    b.focus();
    fireEvent.keyDown(b, { key: "Escape" });
    expect(screen.queryByTestId("mirror-picker")).toBeNull();
    expect(screen.getByTestId("mirror-menu-panel")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId("mirror-add"));
  });
});

describe("GrantsPicker", () => {
  function Grants({ busy = false, onSeen }: { busy?: boolean; onSeen?: (n: number) => void }) {
    const g = useGrants();
    onSeen?.(g.state.rooms.size);
    return <GrantsPicker name="x" rooms={[{ id: "r1", title: "One" }, { id: "r2", title: "Two" }, { id: "r3", title: "Three" }]} state={g.state} onChange={g.set} busy={busy}
      agents={[{ id: "a1", name: "Scout" }, { id: "a2", name: "Mina" }]} />;
  }

  it("busy: every choice is aria-disabled (still focusable) and changes are ignored", () => {
    const seen = vi.fn();
    render(<Grants busy onSeen={seen} />);
    const rooms = screen.getAllByTestId("access-room") as HTMLInputElement[];
    for (const el of [...rooms, screen.getByTestId("access-role-member"), ...screen.getAllByTestId("access-agent")]) {
      expect(el).toHaveAttribute("aria-disabled", "true");
      expect(el).not.toHaveAttribute("disabled");
    }
    fireEvent.click(rooms[0]!);
    fireEvent.click(screen.getByTestId("access-role-member"));
    expect(rooms[0]!.checked).toBe(false);
    expect(screen.getByTestId("access-role-viewer")).toBeChecked();
    expect(seen).not.toHaveBeenCalledWith(1);
  });

  it("idle: the room and agent lists answer the arrow keys", () => {
    render(<Grants />);
    const rooms = screen.getAllByTestId("access-room");
    rooms[0]!.focus();
    fireEvent.keyDown(rooms[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rooms[1]);
    fireEvent.keyDown(rooms[1]!, { key: "End" });
    expect(document.activeElement).toBe(rooms[2]);
    const ag = screen.getAllByTestId("access-agent");
    ag[1]!.focus();
    fireEvent.keyDown(ag[1]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(ag[0]);
    fireEvent.click(rooms[0]!);
    expect(rooms[0]).toBeChecked();
  });
});
