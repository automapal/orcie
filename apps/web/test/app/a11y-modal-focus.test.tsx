// Keyboard a11y sweep [automapal-orcie-fe-3]: Tab stays inside a modal dialog (trapTab), forwards and backwards, and every
// aria-modal element in the app has the handler.
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trapTab } from "../../src/modalFocus";

// jsdom lays nothing out, so every element would look hidden: give each one a box.
beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); });

function Page() {
  return (
    <>
      <button type="button">behind</button>
      <div role="dialog" aria-modal="true" onKeyDown={trapTab}>
        <input aria-label="first" />
        <button type="button" disabled>off</button>
        <button type="button" tabIndex={-1}>skipped</button>
        <button type="button">last</button>
      </div>
    </>
  );
}

describe("a modal keeps Tab inside", () => {
  it("Tab on the last control goes to the first, Shift+Tab on the first to the last", () => {
    render(<Page />);
    const first = screen.getByLabelText("first"), last = screen.getByText("last");
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false); // handled: the browser's own move is cancelled
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
  });
  it("Tab in the middle is left to the browser, and other keys are ignored", () => {
    render(<Page />);
    const first = screen.getByLabelText("first");
    first.focus();
    expect(fireEvent.keyDown(first, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(first, { key: "Enter" })).toBe(true);
    expect(document.activeElement).toBe(first);
  });
  it("every aria-modal dialog in src/ has trapTab", () => {
    const src = join(__dirname, "../../src");
    const files = readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith(".tsx"));
    const missing = files.flatMap((f) => readFileSync(join(src, f), "utf8").split("\n").map((l, i) => ({ l, at: `${f}:${i + 1}` })))
      .filter(({ l }) => /aria-modal/.test(l) && !/trapTab/.test(l)).map(({ at }) => at);
    expect(missing).toEqual([]);
  });
});
