// @vitest-environment jsdom
// [automapal-orcie-fe-3] lead #343: an a11y pass on the relaxed-chat bar and the mirror's ⋯ controls, en + zh-CN. Each step
// that hides its own control hands focus on; the bar's state is a live status that Change is described by; the ask's
// "Relax this chat" is described by the risk; the radio group's name is this bar's own; and busy controls stay focusable
// (aria-disabled, a second press does nothing) so a failure leaves focus where it was, as #304/#1122 do.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { RelaxedChatBar } from "../../src/RelaxedChat";
import { MirrorControls, type MirrorView } from "../../src/MirrorBar";
import type { RelaxedChat, RelaxedMode } from "../../src/api";
import { setLocale, t } from "../../src/i18n";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const esc = (el: Element | null = document.activeElement) => fireEvent.keyDown(el ?? document.body, { key: "Escape" });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.testid;
const noop = () => undefined;
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id));

/** A chat whose setting follows what the bar saved, as the app's does; `gate` holds the save open until released. */
function Chat({ start, gate, fail }: { start: RelaxedChat; gate?: Promise<void>; fail?: boolean }) {
  const [r, setR] = useState<RelaxedChat>(start);
  const onSet = async (mode: RelaxedMode) => {
    if (gate) await gate;
    if (fail) throw new Error("x");
    setR({ mode, effective: mode !== "off" }); // the switch is on in this harness

  };
  return <RelaxedChatBar relaxed={r} canChange onSet={onSet} onSignedOut={noop} />;
}

describe.each(["en", "zh-CN"] as const)("RelaxedChatBar a11y (%s)", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });

  it("fe3-rc-live: the state is a live status, and Change is named and described by it", () => {
    render(<Chat start={{ mode: "default", effective: true }} />);
    const line = screen.getByTestId("chat-relaxed-line");
    expect(line.getAttribute("role")).toBe("status");
    expect(line).toHaveTextContent(t("relaxedChat.relaxedDefault"));
    const change = screen.getByRole("button", { name: t("relaxedChat.change") });
    expect(describedBy(change)).toEqual([line]);
  });

  it("fe3-rc-focus: Change lands on the picked mode; Cancel and Escape go back to Change", () => {
    render(<Chat start={{ mode: "off", effective: false }} />);
    press(screen.getByTestId("chat-relaxed-change"));
    expect(focused()).toBe("chat-relaxed-off");
    expect(screen.getByRole("group", { name: t("relaxedChat.legend") })).toBeTruthy();
    press(screen.getByTestId("chat-relaxed-cancel"));
    expect(screen.queryByTestId("chat-relaxed-pick")).toBeNull();
    expect(focused()).toBe("chat-relaxed-change");
    press(screen.getByTestId("chat-relaxed-change"));
    esc();
    expect(screen.queryByTestId("chat-relaxed-pick")).toBeNull();
    expect(focused()).toBe("chat-relaxed-change");
  });

  it("fe3-rc-ask: Save that asks lands on Relax this chat, described by the risk; the ask's Cancel and Escape go back to Save", () => {
    render(<Chat start={{ mode: "off", effective: false }} />);
    press(screen.getByTestId("chat-relaxed-change"));
    press(screen.getByTestId("chat-relaxed-default"));
    press(screen.getByTestId("chat-relaxed-save"));
    expect(focused()).toBe("chat-relaxed-confirm-yes");
    const yes = screen.getByRole("button", { name: t("relaxedChat.confirm") });
    expect(describedBy(yes)).toEqual([screen.getByTestId("chat-relaxed-confirm-text")]);
    press(screen.getByTestId("chat-relaxed-confirm-no"));
    expect(screen.queryByTestId("chat-relaxed-confirm")).toBeNull();
    expect(focused()).toBe("chat-relaxed-save");
    press(screen.getByTestId("chat-relaxed-save"));
    esc();
    expect(screen.queryByTestId("chat-relaxed-confirm")).toBeNull();
    expect(screen.getByTestId("chat-relaxed-pick")).toBeTruthy();
    expect(focused()).toBe("chat-relaxed-save");
  });

  it("fe3-rc-saved: a saved change goes back to Change, and the new state is in the live status", async () => {
    render(<Chat start={{ mode: "default", effective: true }} />);
    press(screen.getByTestId("chat-relaxed-change"));
    press(screen.getByTestId("chat-relaxed-off"));
    press(screen.getByTestId("chat-relaxed-save"));
    await waitFor(() => expect(focused()).toBe("chat-relaxed-change"));
    expect(screen.getByRole("status")).toHaveTextContent(t("relaxedChat.guarded"));
  });

  it("fe3-rc-gone: a save that takes the bar away goes on to the message box", async () => {
    // The switch is off here: following it leaves nothing to show, so the bar goes.
    function QuietAfter() {
      const [r, setR] = useState<RelaxedChat>({ mode: "off", effective: false });
      return (<>
        <RelaxedChatBar relaxed={r} canChange onSet={async (mode) => setR({ mode, effective: false })} onSignedOut={noop} />
        <textarea data-testid="composer-input" />
      </>);
    }
    render(<QuietAfter />);
    press(screen.getByTestId("chat-relaxed-change"));
    press(screen.getByTestId("chat-relaxed-default"));
    press(screen.getByTestId("chat-relaxed-save"));
    press(screen.getByTestId("chat-relaxed-confirm-yes"));
    await waitFor(() => expect(screen.queryByTestId("chat-relaxed")).toBeNull());
    await waitFor(() => expect(focused()).toBe("composer-input"));
  });

  it("fe3-rc-busy: while saving the controls stay focusable (aria-disabled) and a second press does nothing; a failure keeps focus", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    render(<Chat start={{ mode: "off", effective: false }} gate={gate} fail />);
    press(screen.getByTestId("chat-relaxed-change"));
    press(screen.getByTestId("chat-relaxed-on"));
    press(screen.getByTestId("chat-relaxed-save"));
    const yes = screen.getByTestId("chat-relaxed-confirm-yes");
    press(yes);
    await waitFor(() => expect(yes.getAttribute("aria-disabled")).toBe("true"));
    expect(yes).not.toBeDisabled();
    for (const m of ["default", "on", "off"]) expect(screen.getByTestId(`chat-relaxed-${m}`)).not.toBeDisabled();
    expect(screen.getByTestId("chat-relaxed-confirm-no")).not.toBeDisabled();
    press(screen.getByTestId("chat-relaxed-confirm-no"));
    expect(screen.getByTestId("chat-relaxed-confirm")).toBeTruthy(); // busy: Cancel did nothing
    press(yes);
    await act(async () => { release(); await gate; });
    expect(await screen.findByTestId("chat-relaxed-error")).toHaveAttribute("role", "alert");
    expect(yes.getAttribute("aria-disabled")).toBe("false");
    expect(focused()).toBe("chat-relaxed-confirm-yes"); // the failed control keeps focus, enabled again by the error
  });

  it("fe3-rc-name: two bars' radio groups do not share a name", () => {
    render(<><RelaxedChatBar relaxed={{ mode: "off", effective: false }} canChange onSet={vi.fn()} onSignedOut={noop} />
      <RelaxedChatBar relaxed={{ mode: "on", effective: true }} canChange onSet={vi.fn()} onSignedOut={noop} /></>);
    for (const b of screen.getAllByTestId("chat-relaxed-change")) fireEvent.click(b);
    const names = screen.getAllByTestId("chat-relaxed-on").map((r) => r.getAttribute("name"));
    expect(names[0]).toBeTruthy();
    expect(names[0]).not.toBe(names[1]);
  });
});

const mine = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }];
const base: MirrorView = { hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }] };

/** A mirrored room whose every action waits on `gate` and then fails. */
function Mirror({ gate, ended }: { gate: Promise<void>; ended?: boolean }) {
  const fail = async () => { await gate; throw new Error("x"); };
  return (
    <MirrorControls mirror={ended ? { ...base, state: "ended", ended: "left" } : base} myAgents={mine}
      onAdd={fail} onRemove={fail} onLeave={fail} onArchive={ended ? fail : undefined} />
  );
}
const openAgents = () => { press(screen.getByTestId("mirror-menu")); press(screen.getByTestId("mirror-menu-agents")); };

describe.each(["en", "zh-CN"] as const)("MirrorControls busy (%s)", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });
  const held = () => { let release!: () => void; const gate = new Promise<void>((r) => { release = r; }); return { gate, release }; };

  for (const id of ["mirror-remove", "mirror-leave"] as const) {
    it(`fe3-mirror-busy: ${id} stays focusable while busy, the others ignore presses, and a failure keeps focus on it`, async () => {
      const { gate, release } = held();
      render(<Mirror gate={gate} />);
      openAgents();
      const el = screen.getByTestId(id);
      press(el);
      await waitFor(() => expect(el.getAttribute("aria-disabled")).toBe("true"));
      for (const other of ["mirror-remove", "mirror-add", "mirror-leave"]) expect(screen.getByTestId(other)).not.toBeDisabled();
      press(screen.getByTestId("mirror-add"));
      expect(screen.queryByTestId("mirror-picker")).toBeNull(); // busy: Add did nothing
      el.focus();
      await act(async () => { release(); await gate.catch(noop); });
      expect(await screen.findByTestId("mirror-error")).toHaveAttribute("role", "alert");
      expect(el.getAttribute("aria-disabled")).toBe("false");
      expect(focused()).toBe(id);
    });
  }

  it("fe3-mirror-busy: a picked agent's box stays focusable while it is added, and keeps focus when that fails", async () => {
    const { gate, release } = held();
    render(<Mirror gate={gate} />);
    openAgents();
    press(screen.getByTestId("mirror-add"));
    const box = screen.getByRole("checkbox", { name: "Scout" });
    press(box);
    await waitFor(() => expect(box.getAttribute("aria-disabled")).toBe("true"));
    expect(box).not.toBeDisabled();
    await act(async () => { release(); await gate.catch(noop); });
    expect(await screen.findByTestId("mirror-error")).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });

  it("fe3-mirror-busy: Archive on an ended mirror stays focusable while busy", async () => {
    const { gate, release } = held();
    render(<Mirror gate={gate} ended />);
    const archive = screen.getByRole("button", { name: t("room.menu.archive") });
    press(archive);
    await waitFor(() => expect(archive.getAttribute("aria-disabled")).toBe("true"));
    expect(archive).not.toBeDisabled();
    await act(async () => { release(); await gate.catch(noop); });
    expect(await screen.findByTestId("mirror-error")).toBeTruthy();
    expect(focused()).toBe("room-archive");
  });
});
