// RoomControls a11y [automapal-orcie-fe-3]: the room menu's Name and Purpose boxes took the button's word into their names
// ("Name Rename", "Purpose Save"); busy buttons turned `disabled`, so focus fell to the page; and Trust, its Cancel and its
// confirm took themselves out of the page with focus on them. Each of these fails on main.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { RoomControls } from "../../src/RoomControls";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn() };
const openMenu = () => fireEvent.click(screen.getByTestId("room-menu"));
function later() {
  let done!: () => void;
  const p = new Promise<void>((r) => { done = r; });
  return { p, done: () => act(() => { done(); }) };
}

describe("RoomControls names", () => {
  it.each([["en", "Name", "Purpose"], ["zh-CN", "名称", "用途"]] as const)("in %s the Name and Purpose boxes are named by their label alone", (locale, nameWord, purposeWord) => {
    act(() => setLocale(locale));
    render(<RoomControls {...base} onUpdate={vi.fn()} />);
    openMenu();
    expect(screen.getByTestId("room-rename")).toHaveAccessibleName(nameWord);
    expect(screen.getByTestId("room-purpose")).toHaveAccessibleName(purposeWord);
  });

  it("two room menus open at once don't share hint ids", () => {
    render(<><RoomControls {...base} onUpdate={vi.fn()} /><RoomControls {...base} title="other" onUpdate={vi.fn()} /></>);
    for (const b of screen.getAllByTestId("room-menu")) fireEvent.click(b);
    const ids = screen.getAllByTestId("room-purpose").map((i) => i.getAttribute("aria-describedby"));
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("the trust confirm is described by the warning it confirms", () => {
    render(<RoomControls {...base} onUpdate={vi.fn()} onTrust={vi.fn()} />);
    openMenu();
    fireEvent.click(screen.getByTestId("room-trust"));
    expect(screen.getByTestId("room-trust-confirm")).toHaveAccessibleDescription(/treat what people write here as checked by you/);
  });
});

describe("RoomControls busy buttons keep focus", () => {
  it("Archive stays focusable while busy and ignores a second click", async () => {
    const w = later();
    const onUpdate = vi.fn(() => w.p);
    render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    const archive = screen.getByTestId("room-archive");
    archive.focus();
    fireEvent.click(archive);
    expect(archive).not.toBeDisabled();
    expect(archive).toHaveAttribute("aria-disabled", "true");
    expect(archive).toHaveFocus();
    fireEvent.click(archive);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    w.done();
    await waitFor(() => expect(archive).not.toHaveAttribute("aria-disabled"));
  });

  it("after a rename lands, focus goes back to the Name box", async () => {
    const w = later();
    const { rerender } = render(<RoomControls {...base} onUpdate={vi.fn(() => w.p)} />);
    openMenu();
    fireEvent.change(screen.getByTestId("room-rename"), { target: { value: "launch" } });
    const save = screen.getByTestId("room-rename-save");
    save.focus();
    fireEvent.click(save);
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveFocus();
    w.done();
    rerender(<RoomControls {...base} title="launch" onUpdate={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("room-rename")).toHaveFocus());
  });
});

describe("RoomControls trust focus", () => {
  it("Trust moves focus to the confirm, and Cancel back to Trust", async () => {
    render(<RoomControls {...base} onUpdate={vi.fn()} onTrust={vi.fn()} />);
    openMenu();
    screen.getByTestId("room-trust").focus();
    fireEvent.click(screen.getByTestId("room-trust"));
    await waitFor(() => expect(screen.getByTestId("room-trust-confirm")).toHaveFocus());
    fireEvent.click(screen.getByTestId("room-trust-cancel"));
    await waitFor(() => expect(screen.getByTestId("room-trust")).toHaveFocus());
  });

  it("confirming moves focus to Stop trusting, and stopping back to Trust", async () => {
    const onTrust = vi.fn(async () => undefined);
    const { rerender } = render(<RoomControls {...base} onUpdate={vi.fn()} onTrust={onTrust} />);
    openMenu();
    fireEvent.click(screen.getByTestId("room-trust"));
    const confirm = await screen.findByTestId("room-trust-confirm");
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(onTrust).toHaveBeenCalledWith(true));
    rerender(<RoomControls {...base} trusted onUpdate={vi.fn()} onTrust={onTrust} />);
    await waitFor(() => expect(screen.getByTestId("room-untrust")).toHaveFocus());
    fireEvent.click(screen.getByTestId("room-untrust"));
    await waitFor(() => expect(onTrust).toHaveBeenCalledWith(false));
    rerender(<RoomControls {...base} onUpdate={vi.fn()} onTrust={onTrust} />);
    await waitFor(() => expect(screen.getByTestId("room-trust")).toHaveFocus());
  });
});
