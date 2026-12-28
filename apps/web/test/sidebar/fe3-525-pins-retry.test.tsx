// #525 [automapal-orcie-fe-3]: usePins tries a failed GET /api/me/pins again after 2s, 5s and 15s, then on window focus, until one
// succeeds; saving stays blocked until then, and a load failure never puts up the "couldn't save" message.
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePins } from "../../src/pins";
import { Sidebar } from "../../src/Sidebar";
import { setLocale, t } from "../../src/i18n";

type Get = () => Promise<string[] | undefined>;
function fakeApi(get: Get) {
  const gets = vi.fn(get);
  const setPins = vi.fn(async (ids: readonly string[]) => [...ids]);
  return { api: { pins: gets, setPins }, gets, setPins };
}
const boom = () => Promise.reject(new Error("boom"));
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("#525 usePins retries a failed load", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("tries again after 2s, 5s and 15s, and saving works once a try succeeds", async () => {
    let fails = 3;
    const { api, gets, setPins } = fakeApi(() => (fails-- > 0 ? boom() : Promise.resolve(["r_1", "r_2"])));
    const { result } = renderHook(() => usePins(api, "p_b"));
    await flush();
    expect(gets).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ loaded: true, failed: true, ids: [] });
    await act(async () => { await expect(result.current.set(["r_9"])).rejects.toBeTruthy(); });
    expect(setPins).not.toHaveBeenCalled();
    await wait(1999);
    expect(gets).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(gets).toHaveBeenCalledTimes(2);
    await wait(4999);
    expect(gets).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(gets).toHaveBeenCalledTimes(3);
    await wait(15000);
    expect(gets).toHaveBeenCalledTimes(4);
    expect(result.current).toMatchObject({ loaded: true, failed: false, ids: ["r_1", "r_2"] });
    await act(() => result.current.set(["r_2", "r_1"]));
    expect(setPins).toHaveBeenLastCalledWith(["r_2", "r_1"]);
  });

  it("after the third retry, waits for window focus (one try at a time), and stops listening once it loads", async () => {
    let next: Get = boom;
    const { api, gets } = fakeApi(() => next());
    const { result } = renderHook(() => usePins(api, "p_b"));
    await flush();
    await wait(2000 + 5000 + 15000);
    expect(gets).toHaveBeenCalledTimes(4);
    await wait(120_000);
    expect(gets).toHaveBeenCalledTimes(4);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(gets).toHaveBeenCalledTimes(5);
    expect(result.current.failed).toBe(true);
    let answer: (v: string[]) => void = () => undefined;
    next = () => new Promise((res) => { answer = res; });
    await act(async () => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("focus")); });
    expect(gets).toHaveBeenCalledTimes(6);
    await act(async () => { answer(["r_3"]); });
    expect(result.current).toMatchObject({ failed: false, ids: ["r_3"] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await wait(60_000);
    expect(gets).toHaveBeenCalledTimes(6);
  });

  it("stops retrying when unmounted or switched off", async () => {
    const { api, gets } = fakeApi(boom);
    const { unmount } = renderHook(() => usePins(api, "p_b"));
    await flush();
    unmount();
    await wait(60_000);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(gets).toHaveBeenCalledTimes(1);
    const off = fakeApi(boom);
    const { rerender } = renderHook(({ on }) => usePins(off.api, "p_b", on), { initialProps: { on: true } });
    await flush();
    rerender({ on: false });
    await wait(60_000);
    expect(off.gets).toHaveBeenCalledTimes(1);
  });

  it("a failing load says nothing in the sidebar, however many times it is retried", async () => {
    setLocale("en");
    const { api } = fakeApi(boom);
    function Harness() {
      const pins = usePins(api, "p_b");
      return <Sidebar pins={{ ids: pins.ids, onChange: pins.set }} conversations={[]} agentsLoaded selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} />;
    }
    render(<Harness />);
    await flush();
    await wait(2000 + 5000 + 15000);
    for (let i = 0; i < 3; i++) { fireEvent.focus(window); await flush(); }
    expect(screen.queryByText(t("side.pins.failed"))).toBeNull();
  });
});
