// #1639 [automapal-orcie-frontend]: sidebar search and Pinned rooms.
// Search: a case-insensitive substring of room, chat and agent names (飞书 finds 飞书对接, no pinyin), Enter opens the first match,
// Esc clears, an archived room is found but marked, and 500 rooms filter in under 200 ms.
// Pinned: per person, kept by GET/PUT /api/me/pins (this browser until the server has the route), first in the sidebar in the
// person's order; Pin from the room menu or the row's own menu (right-click, long press, Shift+F10); moved by Alt+arrows, the menu
// or dragging; a room the person can no longer see drops out. en + zh-CN.
// Fails on main: `src/pins.ts`, `Api.pins`/`setPins`, `section-pinned`, `row-menu*`, `row-archived-tag`, `room-pin` and the
// `side.pins.*` strings don't exist there, and Enter/Esc do nothing in the search box.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import { RoomControls } from "../../src/RoomControls";
import { matchConversations, movePin, movePinTo, usePins } from "../../src/pins";
import { Api, PINS_MAX, pinsOf } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import type { ConversationView } from "../../src/contract";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const room = (id: string, title: string, over: Record<string, unknown> = {}) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over }) as unknown as ConversationView;
const ROOMS = [
  room("r_1", "飞书对接"), room("r_2", "Launch"), room("r_3", "Old launch", { archived: true }), room("r_4", "Ｓales"),
  room("d_1", "Ada", { kind: "owner-dm" }),
];
const AGENTS = [{ id: "a_1", name: "Researcher", dmId: "d_1", status: "idle" }] as never;
const ids = (el: HTMLElement) => within(el).queryAllByTestId("conversation-item").map((b) => b.getAttribute("data-id"));

function Harness({ initial = [] as string[], conversations = ROOMS, onSelect = vi.fn(), save }: {
  initial?: string[]; conversations?: readonly ConversationView[]; onSelect?: (c: ConversationView) => void; save?: (ids: readonly string[]) => Promise<void>;
}) {
  const [pins, setPins] = useState<readonly string[]>(initial);
  return <Sidebar conversations={conversations} agents={AGENTS} agentsLoaded selectedId={undefined} onSelect={onSelect} onSignOut={() => undefined}
    pins={{ ids: pins, onChange: async (next) => { if (save) await save(next); setPins(next); } }} />;
}
const search = () => screen.getByTestId("sidebar-search") as HTMLInputElement;
const type = (v: string) => fireEvent.change(search(), { target: { value: v } });
const rowIn = (sec: string, id: string) => within(screen.getByTestId(sec)).getAllByTestId("conversation-item").find((b) => b.getAttribute("data-id") === id)!;

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.useRealTimers(); });

describe("#1639 matching", () => {
  it("is a case-insensitive substring of the title or a name, CJK and full-width included, with no pinyin", () => {
    const m = (q: string) => matchConversations(ROOMS, q, (c) => [c.id === "d_1" ? "Researcher" : undefined]).map((c) => c.id);
    expect(m("飞书")).toEqual(["r_1"]);
    expect(m("对接")).toEqual(["r_1"]);
    expect(m("feishu")).toEqual([]);
    expect(m("LAUNCH")).toEqual(["r_2", "r_3"]);
    expect(m("sales")).toEqual(["r_4"]);
    expect(m("search")).toEqual(["d_1"]);
    expect(m("  ")).toHaveLength(ROOMS.length);
  });
  it("filters 500 rooms in under 200 ms in the sidebar", () => {
    const many = Array.from({ length: 500 }, (_, i) => room(`r_${i}`, i % 7 === 0 ? `项目 ${i} 飞书对接` : `Room number ${i}`));
    render(<Sidebar conversations={many} agentsLoaded selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} />);
    const t0 = performance.now();
    type("飞书");
    const took = performance.now() - t0;
    expect(ids(screen.getByTestId("section-rooms"))).toHaveLength(many.filter((c) => c.title.includes("飞书")).length);
    expect(took).toBeLessThan(200);
  });
  it("moves pins, clamped, and drops onto a place", () => {
    expect(movePin(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(movePin(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(movePinTo(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(movePinTo(["a", "b"], "x", 0)).toEqual(["a", "b"]);
  });
  it("keeps well-formed pin ids only, without repeats, at most PINS_MAX", () => {
    expect(pinsOf({ pins: ["r_1", 4, "r_1", "bad id!", "r_2"] })).toEqual(["r_1", "r_2"]);
    expect(pinsOf({ pins: Array.from({ length: PINS_MAX + 5 }, (_, i) => `r_${i}`) })).toHaveLength(PINS_MAX);
    expect(pinsOf(null)).toEqual([]);
  });
});

describe.each(["en", "zh-CN"] as const)("#1639 sidebar search and Pinned (%s)", (locale) => {
  it("finds an agent's DM by the agent's name, marks an archived match, Enter opens the first match and Esc clears", () => {
    act(() => setLocale(locale));
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    type("researcher");
    expect(ids(screen.getByTestId("section-direct"))).toEqual(["d_1"]);
    type("launch");
    expect(ids(screen.getByTestId("section-rooms"))).toEqual(["r_2", "r_3"]);
    const old = within(screen.getByTestId("archived-list")).getByTestId("conversation-item");
    expect(old.getAttribute("data-archived")).toBe("true");
    expect(within(old).getByTestId("row-archived-tag").textContent).toBe(t("side.archivedTag"));
    expect(within(rowIn("section-rooms", "r_2")).queryByTestId("row-archived-tag")).toBeNull();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    type("飞书");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "r_1" }));
    expect(search().value).toBe("");
    type("zzz");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("sidebar-search-status").textContent).toBe(t("side.noMatches"));
  });

  it("lists pins first, in order, only there; a room the person can't see drops out; search filters them and Enter takes a pin first", () => {
    act(() => setLocale(locale));
    const onSelect = vi.fn();
    render(<Harness initial={["r_2", "r_gone", "r_3"]} onSelect={onSelect} />);
    const pinned = screen.getByTestId("section-pinned");
    expect(pinned.getAttribute("aria-label")).toBe(t("side.pinned"));
    expect(ids(pinned)).toEqual(["r_2", "r_3"]);
    expect(within(rowIn("section-pinned", "r_3")).getByTestId("row-archived-tag")).toBeTruthy();
    expect(ids(screen.getByTestId("section-rooms"))).not.toContain("r_2");
    expect(screen.queryByTestId("archived-toggle")).toBeNull();
    type("launch");
    expect(ids(screen.getByTestId("section-pinned"))).toEqual(["r_2", "r_3"]);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "r_2" }));
    type("飞书");
    expect(screen.queryByTestId("section-pinned")).toBeNull();
  });

  it("pins and unpins from the row menu (right-click), says so, and keeps focus on the room", async () => {
    act(() => setLocale(locale));
    const save = vi.fn(async () => undefined);
    render(<Harness save={save} />);
    expect(screen.queryByTestId("section-pinned")).toBeNull();
    fireEvent.contextMenu(rowIn("section-rooms", "r_4"));
    const menu = screen.getByTestId("row-menu");
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.getAttribute("aria-label")).toBe(t("side.pins.menu", { title: "Ｓales" }));
    const pin = within(menu).getByTestId("row-menu-pin");
    expect(pin.getAttribute("role")).toBe("menuitem");
    expect(pin.textContent).toBe(t("side.pins.pin"));
    expect(document.activeElement).toBe(pin);
    fireEvent.click(pin);
    await waitFor(() => expect(ids(screen.getByTestId("section-pinned"))).toEqual(["r_4"]));
    expect(save).toHaveBeenLastCalledWith(["r_4"]);
    expect(screen.getByTestId("sidebar-pins-status").textContent).toBe(t("side.pins.pinned", { title: "Ｓales" }));
    await waitFor(() => expect(document.activeElement).toBe(rowIn("section-pinned", "r_4")));
    fireEvent.contextMenu(rowIn("section-pinned", "r_4"));
    const unpin = screen.getByTestId("row-menu-pin");
    expect(unpin.textContent).toBe(t("side.pins.unpin"));
    fireEvent.click(unpin);
    await waitFor(() => expect(screen.queryByTestId("section-pinned")).toBeNull());
    expect(save).toHaveBeenLastCalledWith([]);
    expect(screen.getByTestId("sidebar-pins-status").textContent).toBe(t("side.pins.unpinned", { title: "Ｓales" }));
  });

  it("opens the menu with Shift+F10 and a long press (the tap that ends it doesn't open the room); Esc closes it back to the row", () => {
    act(() => setLocale(locale));
    vi.useFakeTimers();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const r2 = rowIn("section-rooms", "r_2");
    expect(r2.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.keyDown(r2, { key: "F10", shiftKey: true });
    expect(screen.getByTestId("row-menu").getAttribute("data-id")).toBe("r_2");
    fireEvent.keyDown(screen.getByTestId("row-menu-pin"), { key: "Escape" });
    expect(screen.queryByTestId("row-menu")).toBeNull();
    expect(document.activeElement).toBe(r2);
    fireEvent.touchStart(r2);
    act(() => { vi.advanceTimersByTime(600); });
    expect(screen.getByTestId("row-menu").getAttribute("data-id")).toBe("r_2");
    fireEvent.touchEnd(r2);
    fireEvent.click(r2);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("row-menu")).toBeNull();
    fireEvent.touchStart(r2);
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.touchEnd(r2);
    fireEvent.click(r2);
    expect(screen.queryByTestId("row-menu")).toBeNull();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("moves a pin with Alt+arrows and the menu, says where, and keeps focus on it", async () => {
    act(() => setLocale(locale));
    const save = vi.fn(async () => undefined);
    render(<Harness initial={["r_1", "r_2", "r_4"]} save={save} />);
    fireEvent.keyDown(rowIn("section-pinned", "r_4"), { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(ids(screen.getByTestId("section-pinned"))).toEqual(["r_1", "r_4", "r_2"]));
    expect(save).toHaveBeenLastCalledWith(["r_1", "r_4", "r_2"]);
    expect(screen.getByTestId("sidebar-pins-status").textContent).toBe(t("side.pins.moved", { title: "Ｓales", pos: 2, count: 3 }));
    await waitFor(() => expect(document.activeElement).toBe(rowIn("section-pinned", "r_4")));
    fireEvent.contextMenu(rowIn("section-pinned", "r_1"));
    expect(screen.queryByTestId("row-menu-up")).toBeNull();
    const down = screen.getByTestId("row-menu-down");
    expect(down.textContent).toBe(t("side.pins.moveDown"));
    fireEvent.keyDown(screen.getByTestId("row-menu-pin"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(down);
    fireEvent.click(down);
    await waitFor(() => expect(ids(screen.getByTestId("section-pinned"))).toEqual(["r_4", "r_1", "r_2"]));
  });

  it("reorders by dragging one pin onto another", async () => {
    act(() => setLocale(locale));
    const save = vi.fn(async () => undefined);
    render(<Harness initial={["r_1", "r_2", "r_4"]} save={save} />);
    const li = (id: string) => rowIn("section-pinned", id).closest("li")!;
    expect(li("r_1").getAttribute("draggable")).toBe("true");
    fireEvent.dragStart(li("r_4"));
    fireEvent.dragOver(li("r_1"));
    expect(li("r_1").getAttribute("data-drop-over")).toBe("true");
    fireEvent.drop(li("r_1"));
    await waitFor(() => expect(ids(screen.getByTestId("section-pinned"))).toEqual(["r_4", "r_1", "r_2"]));
    expect(save).toHaveBeenLastCalledWith(["r_4", "r_1", "r_2"]);
  });

  it("says so when a save fails", async () => {
    act(() => setLocale(locale));
    render(<Harness save={() => Promise.reject(new Error("no"))} />);
    fireEvent.contextMenu(rowIn("section-rooms", "r_2"));
    fireEvent.click(screen.getByTestId("row-menu-pin"));
    await waitFor(() => expect(screen.getByTestId("sidebar-pins-status").textContent).toBe(t("side.pins.failed")));
  });

  it("Pin and Unpin in the room menu", async () => {
    act(() => setLocale(locale));
    const onPin = vi.fn(async () => undefined);
    const { rerender } = render(<RoomControls title="Launch" memberIds={[]} agents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()} pinned={false} onPin={onPin} />);
    fireEvent.click(screen.getByTestId("room-menu"));
    const pin = screen.getByTestId("room-pin");
    expect(pin.textContent).toBe(t("side.pins.pin"));
    fireEvent.click(pin);
    expect(onPin).toHaveBeenCalledWith(true);
    await waitFor(() => expect(screen.getByTestId("room-controls-status").textContent).toBe(t("side.pins.pinned", { title: "Launch" })));
    rerender(<RoomControls title="Launch" memberIds={[]} agents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()} pinned onPin={onPin} />);
    expect(screen.getByTestId("room-pin").textContent).toBe(t("side.pins.unpin"));
    fireEvent.click(screen.getByTestId("room-pin"));
    expect(onPin).toHaveBeenLastCalledWith(false);
  });
});

describe("#1639 usePins: GET/PUT /api/me/pins", () => {
  async function apiWith(handler: (method: string, body: unknown) => Response | Promise<Response>) {
    const calls: { method: string; body: unknown }[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "p_b", displayName: "B", role: "member", secondFactorPassed: true, csrfToken: "tok" });
      if (u !== "/api/me/pins") return json({ error: "missing" }, 404);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, body });
      return handler(method, body);
    }) as unknown as typeof fetch });
    await api.session();
    return { api, calls };
  }

  it("reads the server's order and saves the whole ordered list, adopting what the server kept", async () => {
    let stored = ["r_2", "r_1"];
    const { api, calls } = await apiWith((method, body) => {
      if (method === "PUT") stored = (body as { pins: string[] }).pins.filter((id) => id !== "r_9");
      return json({ pins: stored });
    });
    const { result } = renderHook(() => usePins(api, api.personId));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.ids).toEqual(["r_2", "r_1"]);
    await act(() => result.current.set(["r_1", "r_2", "r_9"]));
    expect(calls.at(-1)).toEqual({ method: "PUT", body: { pins: ["r_1", "r_2", "r_9"] } });
    expect(result.current.ids).toEqual(["r_1", "r_2"]);
    expect(localStorage.length).toBe(0);
  });

  it("puts the old list back and rejects when a save fails", async () => {
    const { api } = await apiWith((method) => (method === "PUT" ? json({ error: "boom" }, 500) : json({ pins: ["r_1"] })));
    const { result } = renderHook(() => usePins(api, api.personId));
    await waitFor(() => expect(result.current.ids).toEqual(["r_1"]));
    await act(async () => { await expect(result.current.set(["r_1", "r_2"])).rejects.toBeTruthy(); });
    expect(result.current.ids).toEqual(["r_1"]);
    expect(result.current.failed).toBe(true);
  });

  it("won't save before a load has succeeded, so the server's pins are never replaced from an empty start", async () => {
    let get: (r: Response) => void = () => undefined;
    let failGet = true;
    const { api, calls } = await apiWith((method) => {
      if (method === "PUT") return json({ pins: ["r_9"] });
      if (failGet) return json({ error: "boom" }, 500);
      return new Promise<Response>((res) => { get = res; });
    });
    const { result, unmount } = renderHook(() => usePins(api, api.personId));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.failed).toBe(true);
    await act(async () => { await expect(result.current.set(["r_9"])).rejects.toBeTruthy(); });
    expect(result.current.ids).toEqual([]);
    unmount();
    failGet = false;
    const slow = renderHook(() => usePins(api, api.personId));
    await act(async () => { await expect(slow.result.current.set(["r_9"])).rejects.toBeTruthy(); });
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    await act(async () => { get(json({ pins: ["r_1", "r_2"] })); });
    await waitFor(() => expect(slow.result.current.ids).toEqual(["r_1", "r_2"]));
    await act(() => slow.result.current.set(["r_1", "r_2", "r_9"]));
    expect(calls.at(-1)).toEqual({ method: "PUT", body: { pins: ["r_1", "r_2", "r_9"] } });
  });

  it("keeps pins in this browser, per person, until the server has the route (404)", async () => {
    const { api, calls } = await apiWith(() => json({ error: "missing" }, 404));
    const { result } = renderHook(() => usePins(api, api.personId));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.ids).toEqual([]);
    await act(() => result.current.set(["r_3", "r_1"]));
    expect(result.current.ids).toEqual(["r_3", "r_1"]);
    expect(JSON.parse(localStorage.getItem("orcie.pins.p_b")!)).toEqual(["r_3", "r_1"]);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    const other = renderHook(() => usePins(api, "p_a"));
    await waitFor(() => expect(other.result.current.loaded).toBe(true));
    expect(other.result.current.ids).toEqual([]);
  });
});
