// Author: automapal-orcie-be-2
// [automapal-orcie-be-2] useFocusAfter when the control it focused is taken out by the next commit: Delete of the last password
// focused the toolbar's Add from the busy commit's effect, then the list went empty, the toolbar went with it and focus fell to the
// page (the e2e a11y-passwords failed 10 in 40 under load). Focus must end on the Add that is shown now.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { useFocusAfter, type FocusTo } from "../../src/focusAfter";

let go: (to: FocusTo) => void = () => undefined;
let step: (n: number) => void = () => undefined;

/** 0: the confirm (aria-disabled while busy) and the toolbar's Add; 1: the same page, one more commit; 2: no toolbar, the empty list's Add. */
function Page() {
  const [n, setN] = useState(0);
  step = setN;
  go = useFocusAfter();
  return (
    <div>
      {n < 2 ? <div className="toolbar"><button type="button" data-testid="add" data-where="toolbar">Add</button></div> : null}
      {n < 2 ? <button type="button" data-testid="confirm" aria-disabled={n === 1 ? "true" : "false"}>Delete</button> : null}
      {n === 2 ? <div className="empty"><button type="button" data-testid="add" data-where="empty">Add</button></div> : null}
      <p>{n}</p>
    </div>
  );
}

describe("useFocusAfter: the focused control goes in the next commit", () => {
  it("focus moves on to the control shown now, not to the page", () => {
    render(<Page />);
    act(() => step(1)); // busy: the confirm is aria-disabled and keeps focus
    act(() => screen.getByTestId("confirm").focus());
    act(() => { go({ testid: "add" }); step(1.5); }); // a commit that still shows the toolbar: Add there gets focus
    expect(document.activeElement?.getAttribute("data-where")).toBe("toolbar");
    act(() => step(2)); // the list is empty: the toolbar is gone
    expect(document.activeElement?.getAttribute("data-where")).toBe("empty");
  });

  it("once the control stays in the page, a later commit leaves focus where the owner put it", () => {
    render(<Page />);
    act(() => step(1));
    act(() => screen.getByTestId("confirm").focus());
    act(() => { go({ testid: "add" }); step(1.5); });
    expect(document.activeElement?.getAttribute("data-where")).toBe("toolbar");
    act(() => step(1)); // the control is still there
    // #355 [automapal-orcie-be-2]: the owner clicks the page (a commit that still shows the control no longer ends it).
    act(() => { fireEvent.pointerDown(document.body); (document.activeElement as HTMLElement).blur(); });
    act(() => step(2)); // focus on the page now is the owner's, not ours to move
    expect(document.activeElement).toBe(document.body);
  });
});
