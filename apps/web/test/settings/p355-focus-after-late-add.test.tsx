// Author: automapal-orcie-be-2
// #355 [automapal-orcie-be-2] useFocusAfter when the old page gets one more commit after focus was put on its control: Delete of
// the last password focused the toolbar's Add from the busy commit's effect, the old page (toolbar still there) committed once
// more, then the toolbar went and the empty list's Add came a commit later. Focus was left on the page (a11y-passwords line 93,
// zh-CN, under load; release 8d860cd). Focus must reach the new Add, and must not be taken back once the owner moved on.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { useFocusAfter, type FocusTo } from "../../src/focusAfter";

let go: (to: FocusTo) => void = () => undefined;
let step: (n: number) => void = () => undefined;

/**
 * n < 2: the toolbar's Add and the confirm (aria-disabled while busy, n = 1); 1.5 and 1.6: the same page, more commits;
 * 2: the toolbar is gone and the empty list has no Add yet; 3: the empty list's Add.
 */
function Page() {
  const [n, setN] = useState(0);
  step = setN;
  go = useFocusAfter();
  return (
    <div>
      {n < 2 ? <div className="toolbar"><button type="button" data-testid="add" data-where="toolbar">Add</button></div> : null}
      {n < 2 ? <button type="button" data-testid="confirm" aria-disabled={n === 1 ? "true" : "false"}>Delete</button> : null}
      {n >= 3 ? <div className="empty"><button type="button" data-testid="add" data-where="empty">Add</button></div> : null}
      <button type="button" data-testid="other">Other</button>
      <p>{n}</p>
    </div>
  );
}

/** Busy, the answer sets `want`, the early effect focuses the toolbar's Add, and the old page commits once more. */
function placedThenOldCommit() {
  render(<Page />);
  act(() => step(1));
  act(() => screen.getByTestId("confirm").focus());
  act(() => { go({ testid: "add" }); step(1.5); });
  expect(document.activeElement?.getAttribute("data-where")).toBe("toolbar");
  act(() => step(1.6)); // one more commit of the old page: the toolbar's Add is still there and has focus
  expect(document.activeElement?.getAttribute("data-where")).toBe("toolbar");
}

describe("useFocusAfter: the old page commits again before the new Add mounts", () => {
  it("focus reaches the empty list's Add that mounts a commit after the toolbar goes", () => {
    placedThenOldCommit();
    act(() => step(2)); // the toolbar is gone: focus fell to the page
    act(() => step(3)); // the empty list's Add is shown now
    expect(document.activeElement?.getAttribute("data-where")).toBe("empty");
  });

  it("focus the owner moved on with a key is left alone", () => {
    placedThenOldCommit();
    const other = screen.getByTestId("other");
    act(() => { fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab" }); other.focus(); });
    act(() => step(2));
    act(() => step(3));
    expect(document.activeElement).toBe(other);
  });

  it("a click on the page ends it: the empty list's Add does not take focus", () => {
    placedThenOldCommit();
    act(() => { fireEvent.pointerDown(document.body); (document.activeElement as HTMLElement).blur(); });
    act(() => step(2));
    act(() => step(3));
    expect(document.activeElement).toBe(document.body);
  });
});
