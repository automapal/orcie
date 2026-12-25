// #319 [automapal-orcie-fe-2] ModelSelect's filter by keyboard (Enter / ArrowDown go to the list without submitting a form; Esc
// clears typed words without closing the dialog around it, and an empty filter lets Esc through), and @mentions chipped in
// Chinese text that has no space before the @.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelSelect, type ModelOption } from "../../src/ModelSelect";
import { MessageText } from "../../src/MessageText";
import { MentionNames } from "../../src/MentionChips";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const many: ModelOption[] = Array.from({ length: 40 }, (_, i) => ({ value: `gpt-5.${i}`, label: `gpt-5.${i}` }));

function Harness({ onSubmit, onOuterKey }: { onSubmit?: () => void; onOuterKey?: (e: KeyboardEvent) => void }) {
  const [v, setV] = useState("gpt-5.0");
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }} onKeyDown={(e) => onOuterKey?.(e.nativeEvent)}>
      <ModelSelect className="x" caption="Model" testId="m" value={v} options={many} onChange={setV} />
    </form>
  );
}

describe("model filter by keyboard", () => {
  it("Enter and ArrowDown move focus to the list and never submit the form", () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const f = screen.getByTestId("m-filter");
    f.focus();
    fireEvent.change(f, { target: { value: "5.1" } });
    fireEvent.keyDown(f, { key: "Enter" });
    expect(screen.getByTestId("m")).toHaveFocus();
    f.focus();
    fireEvent.keyDown(f, { key: "ArrowDown" });
    expect(screen.getByTestId("m")).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Esc with words typed clears them and keeps focus; the dialog around it doesn't see the key", () => {
    const outer = vi.fn();
    const doc = vi.fn();
    document.addEventListener("keydown", doc);
    try {
      render(<Harness onOuterKey={outer} />);
      const f = screen.getByTestId("m-filter") as HTMLInputElement;
      f.focus();
      fireEvent.change(f, { target: { value: "5.1" } });
      fireEvent.keyDown(f, { key: "Escape" });
      expect(f.value).toBe("");
      expect(f).toHaveFocus();
      expect(outer).not.toHaveBeenCalled();
      expect(doc).not.toHaveBeenCalled();
      // Empty: Esc goes through, so the dialog closes as before.
      fireEvent.keyDown(f, { key: "Escape" });
      expect(outer).toHaveBeenCalledTimes(1);
      expect(doc).toHaveBeenCalledTimes(1);
    } finally { document.removeEventListener("keydown", doc); }
  });

  it("the filter is described by the match count, in 简体中文 too", () => {
    act(() => setLocale("zh-CN"));
    render(<Harness />);
    const f = screen.getByTestId("m-filter");
    const status = screen.getByTestId("m-matches");
    expect(f.getAttribute("aria-describedby")).toBe(status.id);
    expect(status).toHaveAttribute("role", "status");
    fireEvent.change(f, { target: { value: "5.1" } });
    expect(status).not.toBeEmptyDOMElement();
    expect(status.textContent).not.toMatch(/other model/);
  });
});

describe("mention chips in Chinese and other text", () => {
  const chips = (text: string) => {
    const { container } = render(<MentionNames.Provider value={["ann", "小助手"]}><MessageText text={text} /></MentionNames.Provider>);
    return Array.from(container.querySelectorAll(".at")).map((e) => e.textContent);
  };
  it.each([
    ["请@ann看看", ["@ann"]],
    ["（@ann）", ["@ann"]],
    ["hi @ann", ["@ann"]],
    ["@小助手 你好", ["@小助手"]],
    ["@ann.", ["@ann"]],
  ])("chips %s", (text, want) => { expect(chips(text)).toEqual(want); });
  it.each(["a@ann.com", "x.com/@ann", "café@ann", "@@ann"])("doesn't chip %s", (text) => { expect(chips(text)).toEqual([]); });
});
