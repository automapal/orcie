// #446 a11y pass [automapal-orcie-fe-4]: the agent menu, in en and zh-CN. It is a role=menu named for the agent; Escape closes it
// and focus goes back to its button. What is still being sent (a restart, an autonomy level, "Don't add to shared rooms") keeps
// its items focusable but aria-disabled, and a second click in the same tick sends nothing, so each change is sent once.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMenu, type AgentMenuActions } from "../../src/AgentMenu";
import { setLocale, t } from "../../src/i18n";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); act(() => setLocale("en")); });

function later() {
  let ok!: () => void;
  const p = new Promise<void>((a) => { ok = a; });
  return { p, ok };
}
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const base = (over: Partial<AgentMenuActions> = {}): AgentMenuActions => ({ onRestart: vi.fn(async () => undefined), onLayoff: vi.fn(async () => ({})), onProfile: vi.fn(), ...over });
async function openMenu() {
  fireEvent.click(screen.getByTestId("agent-menu"));
  await waitFor(() => expect(screen.getByRole("menu")).toHaveAttribute("data-placed", "true"));
  return screen.getByRole("menu");
}

describe.each(["en", "zh-CN"] as const)("#446 agent menu a11y (%s)", (locale) => {
  it("a menu named for the agent; Escape closes it and focus goes back to its button", async () => {
    act(() => setLocale(locale));
    render(<AgentMenu agent={{ id: "w1", name: "Writer", autonomy: "off" }} actions={base({ onAutonomy: vi.fn(async () => undefined) })} onLaidOff={() => undefined} />);
    const button = screen.getByTestId("agent-menu");
    expect(button).toHaveAccessibleName(t("agent.manage.aria", { name: "Writer" }));
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    act(() => button.focus());
    const menu = await openMenu();
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(menu).toHaveAccessibleName(t("agent.manage.aria", { name: "Writer" }));
    expect(within(menu).getByRole("menuitem", { name: t("agent.restart") })).toBeInTheDocument();
    const group = within(menu).getByRole("group", { name: t("agent.autonomy") });
    expect(within(group).getAllByRole("menuitemradio")).toHaveLength(3);
    // The group's name is said once: its visible label is hidden from the reading order.
    expect(within(group).getByText(t("agent.autonomy"))).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("menu-profile")).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId("menu-profile"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    await tick();
    expect(button).toHaveFocus();
  });

  it("a double click on Restart sends one restart; the menu's Restart is aria-disabled while it runs", async () => {
    act(() => setLocale(locale));
    const run = later();
    const onRestart = vi.fn(() => run.p);
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={base({ onRestart })} onLaidOff={() => undefined} showRestart />);
    const hdr = screen.getByTestId("header-restart");
    act(() => { fireEvent.click(hdr); fireEvent.click(hdr); });
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(hdr).toHaveTextContent(t("agent.restarting"));
    expect(hdr).toHaveAttribute("aria-disabled", "true");
    await act(async () => { run.ok(); });
    expect(hdr).toHaveAttribute("aria-disabled", "false");
    await openMenu();
    const item = screen.getByTestId("menu-restart");
    expect(item).toHaveAttribute("aria-disabled", "false");
    act(() => { fireEvent.click(item); fireEvent.click(item); });
    expect(onRestart).toHaveBeenCalledTimes(2);
  });

  it("while an autonomy level is sent its items are aria-disabled and a second pick sends nothing", async () => {
    act(() => setLocale(locale));
    const run = later();
    const onAutonomy = vi.fn(() => run.p);
    render(<AgentMenu agent={{ id: "w1", name: "Writer", autonomy: "off" }} actions={base({ onAutonomy })} onLaidOff={() => undefined} />);
    await openMenu();
    const sup = screen.getByRole("menuitemradio", { name: t("agent.autonomy.sup") });
    expect(sup).toHaveAttribute("aria-disabled", "false");
    act(() => { fireEvent.click(sup); fireEvent.click(sup); });
    expect(onAutonomy).toHaveBeenCalledTimes(1);
    await openMenu();
    for (const r of screen.getAllByRole("menuitemradio")) { expect(r).toHaveAttribute("aria-disabled", "true"); expect(r).not.toBeDisabled(); }
    fireEvent.click(screen.getByTestId("autonomy-off"));
    expect(onAutonomy).toHaveBeenCalledTimes(1);
    // An aria-disabled item does nothing, the menu included: it stays open until Escape.
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("autonomy-off"), { key: "Escape" });
    await act(async () => { run.ok(); });
    expect(screen.getByTestId("agent-menu-live")).toHaveTextContent(t("agent.autonomy.supNote", { name: "Writer" }));
    await openMenu();
    expect(screen.getByTestId("autonomy-off")).toHaveAttribute("aria-disabled", "false");
  });

  it("while \"Don't add to shared rooms\" is sent its item is aria-disabled and a second click sends nothing", async () => {
    act(() => setLocale(locale));
    const run = later();
    const onSharedRooms = vi.fn(() => run.p);
    render(<AgentMenu agent={{ id: "w1", name: "Writer", noSharedRooms: false }} actions={base({ onSharedRooms })} onLaidOff={() => undefined} />);
    await openMenu();
    const item = screen.getByTestId("menu-no-shared-rooms");
    expect(item).toHaveAttribute("aria-disabled", "false");
    act(() => { fireEvent.click(item); fireEvent.click(item); });
    expect(onSharedRooms).toHaveBeenCalledTimes(1);
    await openMenu();
    expect(screen.getByTestId("menu-no-shared-rooms")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("menu-no-shared-rooms"));
    expect(onSharedRooms).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("menu-no-shared-rooms"), { key: "Escape" });
    await act(async () => { run.ok(); });
    await openMenu();
    expect(screen.getByTestId("menu-no-shared-rooms")).toHaveAttribute("aria-disabled", "false");
  });
});
