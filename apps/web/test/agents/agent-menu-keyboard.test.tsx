// Board #232 [automapal-orcie-fe-4]: the agent menu is a role=menu, so it works as the ARIA menu button pattern says: focus
// goes into it when it opens, the arrows (wrapping), Home and End move between its items, Escape and Tab out close it, and a
// running restart keeps focus on its button instead of dropping it to the page.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMenu } from "../../src/AgentMenu";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); });
const actions = () => ({ onRestart: vi.fn(async () => undefined), onLayoff: vi.fn(async () => ({})), onProfile: vi.fn() });
const open = async () => {
  render(<><AgentMenu agent={{ id: "w1", name: "Writer" }} actions={actions()} onLaidOff={() => undefined} /><button data-testid="after">after</button></>);
  fireEvent.click(screen.getByTestId("agent-menu"));
  await waitFor(() => expect(screen.getByRole("menu")).toHaveAttribute("data-placed", "true"));
  return screen.getByRole("menu");
};
const ids = () => Array.from(screen.getByRole("menu").querySelectorAll("[role^=menuitem]")).map((e) => e.getAttribute("data-testid"));

describe("the agent menu by keyboard (Board #232)", () => {
  it("opening it focuses its first item", async () => {
    await open();
    expect(document.activeElement).toBe(screen.getByTestId("menu-profile"));
  });
  it("the arrows move between items and wrap; Home and End go to the ends", async () => {
    const menu = await open();
    expect(ids()).toEqual(["menu-profile", "menu-restart", "menu-layoff"]);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("menu-restart"));
    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("menu-layoff"));
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("menu-profile"));
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("menu-layoff"));
    fireEvent.keyDown(menu, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByTestId("menu-profile"));
  });
  it("focus leaving it (Tab) closes it", async () => {
    await open();
    fireEvent.blur(screen.getByTestId("menu-profile"), { relatedTarget: screen.getByTestId("after") });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByTestId("agent-menu")).toHaveAttribute("aria-expanded", "false");
  });
  it("focus moving inside it keeps it open", async () => {
    await open();
    fireEvent.blur(screen.getByTestId("menu-profile"), { relatedTarget: screen.getByTestId("menu-restart") });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
  it("while a restart runs the menu button stays focusable (aria-disabled) and does not open", async () => {
    let done!: () => void;
    const a = { ...actions(), onRestart: vi.fn(() => new Promise<void>((r) => { done = r; })) };
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={a} onLaidOff={() => undefined} />);
    const button = screen.getByTestId("agent-menu");
    fireEvent.click(button);
    fireEvent.click(screen.getByTestId("menu-restart"));
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
    await act(async () => { done(); });
    expect(button).toHaveAttribute("aria-disabled", "false");
  });
  it("in Chinese the same keys work", async () => {
    act(() => setLocale("zh-CN"));
    const menu = await open();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("menu-restart"));
  });
});
