// @vitest-environment jsdom
// [automapal-orcie-frontend] #216: keyboard focus after every action in the mirrored room's ⋯ menu (Agents in this room…,
// Add my agent, an add, a remove, Done, Leave, Archive, Escape) and on the Activity page (Load older); names and live regions; en + zh-CN.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MirrorControls, type MirrorView } from "../../src/MirrorBar";
import { ActivityFeed } from "../../src/ActivityFeed";
import type { Api } from "../../src/api";
import type { ActivityEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

// jsdom lays nothing out; the popover only hands focus back to a control that is shown (as in a11y-return-focus).
beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const esc = (el: Element | null = document.activeElement) => fireEvent.keyDown(el ?? document.body, { key: "Escape" });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.testid;
const mine = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }];
const base: MirrorView = { hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }] };

/** A room whose agent list and state follow what the controls did, as the app's does. */
function Room({ start = base, archive, failLeave }: { start?: MirrorView; archive?: boolean; failLeave?: boolean }) {
  const [m, setM] = useState<MirrorView>(start);
  const [archived, setArchived] = useState(false);
  return (
    <MirrorControls mirror={m} myAgents={mine} archived={archived}
      hostAgents={[{ agentId: "h1", name: "Hal", activity: { state: "idle" } }] as never}
      onAdd={async (id) => setM((v) => ({ ...v, agents: [...v.agents, { agentId: id, name: mine.find((a) => a.id === id)!.name }] }))}
      onRemove={async (id) => setM((v) => ({ ...v, agents: v.agents.filter((a) => a.agentId !== id) }))}
      onLeave={async () => { if (failLeave) throw new Error("x"); setM((v) => ({ ...v, state: "ended", ended: "left" })); }}
      onArchive={archive ? async (a) => setArchived(a) : undefined} />
  );
}
const openAgents = () => { press(screen.getByTestId("mirror-menu")); press(screen.getByTestId("mirror-menu-agents")); };

describe.each(["en", "zh-CN"] as const)("MirrorControls keyboard (%s)", (locale) => {
  const setup = (p: Parameters<typeof Room>[0] = {}) => { act(() => setLocale(locale)); render(<Room {...p} />); openAgents(); };

  it("Agents in this room… lands on Add my agent; Add's picker is named by aria-controls", () => {
    setup();
    expect(focused()).toBe("mirror-add");
    const add = screen.getByTestId("mirror-add");
    expect(add.getAttribute("aria-controls")).toBeNull();
    press(add);
    expect(add.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(add.getAttribute("aria-controls")!)).toBe(screen.getByTestId("mirror-picker"));
  });

  it("Escape in the picker closes only the picker, back on Add; a second Escape closes the menu, back on ⋯", async () => {
    setup();
    press(screen.getByTestId("mirror-add"));
    (screen.getAllByRole("checkbox")[0] as HTMLElement).focus();
    esc();
    expect(screen.queryByTestId("mirror-picker")).toBeNull();
    expect(screen.getByTestId("mirror-menu-panel")).toBeTruthy();
    expect(focused()).toBe("mirror-add");
    esc();
    expect(screen.queryByTestId("mirror-menu-panel")).toBeNull();
    await waitFor(() => expect(focused()).toBe("mirror-menu"));
  });

  it("adding an agent closes the picker and keeps focus on Add", async () => {
    setup();
    press(screen.getByTestId("mirror-add"));
    press(screen.getAllByRole("checkbox")[0] as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("mirror-remove")).toHaveLength(2));
    await waitFor(() => expect(focused()).toBe("mirror-add"));
  });

  it("removing an agent (its Remove goes away) moves focus to Add", async () => {
    setup();
    press(screen.getByTestId("mirror-remove"));
    await waitFor(() => expect(screen.queryByTestId("mirror-remove")).toBeNull());
    await waitFor(() => expect(focused()).toBe("mirror-add"));
  });

  it("Done closes the menu and returns focus to ⋯", async () => {
    setup();
    press(screen.getByTestId("mirror-less"));
    expect(screen.queryByTestId("mirror-menu-panel")).toBeNull();
    await waitFor(() => expect(focused()).toBe("mirror-menu"));
  });

  it("a failed Leave keeps focus on Leave next to the error", async () => {
    setup({ failLeave: true });
    press(screen.getByTestId("mirror-leave"));
    await waitFor(() => expect(screen.getByTestId("mirror-error")).toBeTruthy());
    expect(focused()).toBe("mirror-leave");
  });

  it("Leave lands on the Archive button that replaces the menu; Archive keeps it there", async () => {
    setup({ archive: true });
    press(screen.getByTestId("mirror-leave"));
    await waitFor(() => expect(focused()).toBe("room-archive"));
    const before = screen.getByTestId("room-archive").textContent;
    press(screen.getByTestId("room-archive"));
    await waitFor(() => expect(screen.getByTestId("room-archive").textContent).not.toBe(before));
    expect(focused()).toBe("room-archive");
  });

  it("the host agents' list is named by its title through a unique id", () => {
    act(() => setLocale(locale));
    render(<><Room /><Room /></>);
    for (const menu of screen.getAllByTestId("mirror-menu")) press(menu);
    // Two popovers: open each one's agents view in turn (opening one closes the other on mousedown only, not in jsdom clicks).
    for (const item of screen.getAllByTestId("mirror-menu-agents")) press(item);
    const lists = screen.getAllByTestId("mirror-host-activity");
    expect(lists).toHaveLength(2);
    const ids = lists.map((l) => l.getAttribute("aria-labelledby")!);
    expect(new Set(ids).size).toBe(2);
    for (const [i, l] of lists.entries()) expect(document.getElementById(ids[i]!)?.textContent).toBe(screen.getAllByTestId("mirror-host-title")[i]!.textContent);
    expect(lists[0]!.getAttribute("aria-labelledby")).not.toBe("mirror-host-title");
  });
});

const entry = (id: number): ActivityEntry => ({ id, agentId: "a1", conversationId: "c1", tool: "web_search", summary: "x", startedAt: "2026-12-24T10:00:00Z", endedAt: "2026-12-24T10:00:01Z", ok: true } as ActivityEntry);
const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => entry(from - i));

function feed(activity: Api["activity"]) {
  render(<ActivityFeed api={{ activity } as Api} agents={[{ id: "a1", name: "Scout" }]} conversationTitle={() => undefined}
    isWorking={() => false} onOpenConversation={() => {}} onSignedOut={() => {}} />);
}

describe.each([["en", "Tool calls"], ["zh-CN", "工具调用"]] as const)("ActivityFeed a11y (%s)", (locale, listName) => {
  it("the list is named; loading and the empty line are status messages", async () => {
    act(() => setLocale(locale));
    let done!: (v: ActivityEntry[]) => void;
    feed(() => new Promise((r) => { done = r; }));
    expect(screen.getByTestId("activity-loading").getAttribute("role")).toBe("status");
    expect(screen.getByRole("list", { name: listName })).toBe(screen.getByTestId("activity-list"));
    await act(async () => done([]));
    expect(screen.getByTestId("activity-empty").getAttribute("role")).toBe("status");
  });

  it("Load older keeps focus on itself while more remain, then on the list once it goes away", async () => {
    act(() => setLocale(locale));
    const activity = vi.fn()
      .mockResolvedValueOnce(page(1000, 100))
      .mockResolvedValueOnce(page(900, 100))
      .mockResolvedValueOnce(page(800, 3));
    feed(activity);
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(100));
    press(screen.getByTestId("activity-more"));
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(200));
    await waitFor(() => expect(focused()).toBe("activity-more"));
    press(screen.getByTestId("activity-more"));
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(203));
    expect(screen.queryByTestId("activity-more")).toBeNull();
    await waitFor(() => expect(focused()).toBe("activity-list"));
  });

  it("a failed Load older keeps focus on the button next to the error", async () => {
    act(() => setLocale(locale));
    const activity = vi.fn().mockResolvedValueOnce(page(1000, 100)).mockRejectedValueOnce(new Error("x"));
    feed(activity);
    await waitFor(() => expect(screen.getByTestId("activity-more")).toBeTruthy());
    press(screen.getByTestId("activity-more"));
    await waitFor(() => expect(screen.getByTestId("activity-error")).toBeTruthy());
    await waitFor(() => expect(focused()).toBe("activity-more"));
  });
});
