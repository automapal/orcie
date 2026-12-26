// [automapal-orcie-frontend] #237 a11y pass on CallDetail, ToolCalls and TrustMark, in English and Chinese: what Loading and
// "nothing kept" announce, the names of the places focus lands on, Copied after a second copy, and the trust mark's note.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallDetail, DetailLoader } from "../../src/CallDetail";
import { TrustMark } from "../../src/TrustMark";
import type { ActivityDetail } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.useRealTimers(); });

const detail = (over: Partial<ActivityDetail> = {}): ActivityDetail => ({
  input: '{"query":"grinder"}', inputBytes: 19, inputTruncated: false, output: "one\ntwo", outputBytes: 7, outputTruncated: false, withheld: false, ...over,
});
const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`).join("\n");

describe.each(["en", "zh-CN"] as const)("#237 call detail and trust mark a11y (%s)", (locale) => {
  const w = locale === "en"
    ? { show: "Input and output", loading: "Loading…", none: "Nothing was kept", copied: "Copied", output: "Output" }
    : { show: "输入和输出", loading: "正在加载…", none: "这次调用没有保留任何内容", copied: "已复制", output: "输出" };

  it("one status, there before opening, says Loading and then that nothing was kept", async () => {
    act(() => setLocale(locale));
    let release!: () => void;
    const load = vi.fn(() => new Promise<ActivityDetail | undefined>((ok) => { release = () => ok(undefined); }));
    render(<DetailLoader.Provider value={load}><CallDetail id={7} tool="t" hasDetail tainted={false} /></DetailLoader.Provider>);
    const status = screen.getByTestId("call-detail-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(status).toHaveTextContent(w.loading);
    act(() => release());
    await waitFor(() => expect(status).toHaveTextContent(w.none));
    expect(screen.getByTestId("call-detail-status")).toBe(status);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(status).toHaveTextContent("");
  });

  it("the detail box Try again focuses is a named group", async () => {
    act(() => setLocale(locale));
    render(<DetailLoader.Provider value={async () => detail()}><CallDetail id={7} tool="t" hasDetail tainted={false} /></DetailLoader.Provider>);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(screen.getByRole("group", { name: w.show })).toBe(screen.getByTestId("call-detail"));
  });

  it("a scrolling <pre> that takes a Tab stop is named by its block", async () => {
    act(() => setLocale(locale));
    const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.textContent!.includes("l12") ? 500 : 50; });
    const box = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    try {
      render(<DetailLoader.Provider value={async () => detail({ output: lines(12) })}><CallDetail id={7} tool="t" hasDetail tainted={false} /></DetailLoader.Provider>);
      fireEvent.click(screen.getByTestId("call-detail-toggle"));
      const out = await screen.findByTestId("call-output-pre");
      fireEvent.click(screen.getByTestId("call-output-more"));
      await waitFor(() => expect(out).toHaveAttribute("tabindex", "0"));
      expect(screen.getByRole("group", { name: w.output })).toBe(out);
      expect(screen.getByTestId("call-input-pre")).not.toHaveAttribute("aria-labelledby");
    } finally { tall.mockRestore(); box.mockRestore(); }
  });

  it("a second copy keeps Copied for its own 2 seconds, and is announced again", async () => {
    act(() => setLocale(locale));
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    render(<DetailLoader.Provider value={async () => detail()}><CallDetail id={7} tool="t" hasDetail tainted={false} /></DetailLoader.Provider>);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    const copy = await screen.findByTestId("call-output-copy");
    const status = screen.getByTestId("call-output-copy-status");
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(copy); });
    expect(status).toHaveTextContent(w.copied);
    await act(async () => { vi.advanceTimersByTime(1500); });
    const seen: string[] = [];
    const obs = new MutationObserver(() => seen.push(status.textContent ?? ""));
    obs.observe(status, { childList: true, characterData: true, subtree: true });
    await act(async () => { fireEvent.click(copy); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    obs.disconnect();
    expect(seen).toContain("");
    expect(status).toHaveTextContent(w.copied);

    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(status).toHaveTextContent("");
  });

  it("trust mark: aria-controls only while the note is there; Esc hides it, focus stays, the key is marked handled", () => {
    act(() => setLocale(locale));
    const outer = vi.fn((e: React.KeyboardEvent) => e.defaultPrevented);
    render(<div onKeyDown={outer}><TrustMark testId="m" label="mark" note="the note" /></div>);
    const mark = screen.getByTestId("m");
    expect(mark).not.toHaveAttribute("aria-controls");
    mark.focus();
    fireEvent.click(mark);
    expect(mark).toHaveAttribute("aria-expanded", "true");
    expect(mark).toHaveAttribute("aria-controls", screen.getByTestId("m-note").id);
    fireEvent.keyDown(mark, { key: "Escape" });
    expect(screen.queryByTestId("m-note")).toBeNull();
    expect(mark).toHaveAttribute("aria-expanded", "false");
    expect(mark).not.toHaveAttribute("aria-controls");
    expect(mark).toHaveFocus();
    expect(outer).toHaveLastReturnedWith(true);
    fireEvent.keyDown(mark, { key: "Escape" });
    expect(outer).toHaveLastReturnedWith(false);
  });
});
