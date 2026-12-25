// Board #232 MessageText + Root a11y pass [automapal-orcie-fe-4].
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageText } from "../../src/MessageText";
import { Broke, TooBusy } from "../../src/Root";
import { setLocale } from "../../src/i18n";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); act(() => setLocale("en")); });

function wide(on: boolean) {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(on ? 900 : 100);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
}

describe("code block Copy", () => {
  it("keeps its name and focus, says the result once through an always-mounted status, then clears it", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
    render(<MessageText text={"```\nls\n```"} />);
    const button = screen.getByTestId("code-copy"), live = screen.getByTestId("code-copy-live");
    expect(live).toHaveAttribute("role", "status");
    expect(live).toHaveTextContent("");
    expect(button).not.toContainElement(live);
    button.focus();
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(button); await Promise.resolve(); });
    expect(live).toHaveTextContent("Copied");
    expect(button).toHaveAccessibleName("Copy code");
    expect(document.activeElement).toBe(button);
    act(() => { vi.advanceTimersByTime(1600); });
    expect(live).toHaveTextContent("");
    expect(screen.getByTestId("code-copy")).toHaveTextContent("Copy");
  });
  it("a second press restarts the wait instead of being cut short by the first", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
    render(<MessageText text={"```\nls\n```"} />);
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByTestId("code-copy")); await Promise.resolve(); });
    act(() => { vi.advanceTimersByTime(1000); });
    await act(async () => { fireEvent.click(screen.getByTestId("code-copy")); await Promise.resolve(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByTestId("code-copy-live")).toHaveTextContent("Copied");
  });
  it("the status is in Chinese under zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("no"); }) }, configurable: true });
    render(<MessageText text={"```\nls\n```"} />);
    fireEvent.click(screen.getByTestId("code-copy"));
    await waitFor(() => expect(screen.getByTestId("code-copy-live")).toHaveTextContent("复制失败"));
    expect(screen.getByTestId("code-copy")).toHaveAccessibleName("复制代码");
  });
  it("a re-render keeps the same Copy button, so focus on it survives the list updating", () => {
    const { rerender } = render(<MessageText text={"```\nls\n```"} />);
    const before = screen.getByTestId("code-copy");
    before.focus();
    rerender(<MessageText text={"```\nls\n```"} mentionNames={[]} />);
    expect(screen.getByTestId("code-copy")).toBe(before);
    expect(document.activeElement).toBe(before);
  });
});

describe("sideways-scrolling code and tables", () => {
  const TEXT = "```\nx\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |";
  it("a box that scrolls is a named, focusable region", () => {
    wide(true);
    render(<MessageText text={TEXT} />);
    const pre = screen.getByTestId("code-block").querySelector("pre")!;
    expect(pre).toHaveAttribute("tabindex", "0");
    expect(pre).toHaveAttribute("role", "region");
    expect(pre).toHaveAccessibleName("Code, scrolls sideways");
    expect(screen.getByTestId("post-table")).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("post-table")).toHaveAccessibleName("Table, scrolls sideways");
  });
  it("a box that fits adds no tab stop and no region", () => {
    wide(false);
    render(<MessageText text={TEXT} />);
    expect(screen.getByTestId("code-block").querySelector("pre")).not.toHaveAttribute("tabindex");
    expect(screen.getByTestId("post-table")).not.toHaveAttribute("role");
    expect(screen.queryAllByRole("region")).toHaveLength(0);
  });
  it("names them in Chinese under zh-CN", () => {
    act(() => setLocale("zh-CN"));
    wide(true);
    render(<MessageText text={TEXT} />);
    expect(screen.getByTestId("post-table")).toHaveAccessibleName("表格，可横向滚动");
    expect(screen.getByTestId("code-block").querySelector("pre")).toHaveAccessibleName("代码，可横向滚动");
  });
  it("text growing in place without the box resizing makes it a region, and shrinking back removes it", () => {
    wide(false);
    const { rerender } = render(<MessageText text={TEXT} />);
    expect(screen.queryAllByRole("region")).toHaveLength(0);
    vi.restoreAllMocks();
    wide(true);
    rerender(<MessageText text={"```\nx a long line that streamed in\n```\n\n| a | b |\n|---|---|\n| 1 | 2 a long cell |"} />);
    expect(screen.getByTestId("code-block").querySelector("pre")).toHaveAttribute("role", "region");
    expect(screen.getByTestId("post-table")).toHaveAttribute("role", "region");
    vi.restoreAllMocks();
    wide(false);
    rerender(<MessageText text={TEXT} />);
    expect(screen.queryAllByRole("region")).toHaveLength(0);
  });
});

describe("whole-page notices keep <main>", () => {
  for (const [label, ui, id] of [
    ["too many requests", <TooBusy kind="limit" retryMs={0} />, "too-many-requests"],
    ["load failed", <TooBusy kind="load" />, "load-failed"],
    ["broke", <Broke error={new Error("boom")} />, "page-broke"],
  ] as const) {
    it(`${label}: main landmark, alert on the words only, heading focused`, () => {
      render(ui);
      expect(screen.getByRole("main")).toHaveAttribute("data-testid", id);
      const alert = screen.getByRole("alert");
      expect(alert.querySelector("button")).toBeNull();
      expect(screen.getByTestId("reload-page")).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
      expect(alert).toContainElement(screen.getByRole("heading", { level: 1 }));
    });
  }
});
