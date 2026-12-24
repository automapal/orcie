// #282 [automapal-orcie-fe-2]: useFocusAfter's move happens when the target comes in with a child's render only; focus on
// another control (aria-disabled too, as callers keep it on the pressed button) still stays.
import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { useFocusAfter, type FocusTo } from "../../src/focusAfter";

const TO: FocusTo = { testid: "target" };
let showChild: (v: boolean) => void = () => undefined;
let ask: (to: FocusTo) => void = () => undefined;

function Child() {
  const [on, setOn] = useState(false);
  showChild = setOn;
  return on ? <button type="button" data-testid="target">t</button> : null;
}
function Owner({ children }: { children?: React.ReactNode }) {
  ask = useFocusAfter();
  const [, bump] = useState(0);
  return <div><button type="button" data-testid="other">o</button><button type="button" data-testid="busy" aria-disabled="true">b</button>
    <button type="button" data-testid="rerender" onClick={() => bump((n) => n + 1)}>r</button>{children}</div>;
}
const frames = (n: number) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); });

describe("#282 useFocusAfter", () => {
  it("a target drawn by a child's own render, after the owner's last render, gets focus", async () => {
    render(<Owner><Child /></Owner>);
    act(() => { ask(TO); screen.getByTestId("rerender").click(); (document.activeElement as HTMLElement).blur(); });
    act(() => showChild(true));
    await waitFor(() => expect(screen.getByTestId("target")).toHaveFocus());
  });
  it("a child-drawn target that comes in late (a loaded machine, more than a few dozen frames) still gets focus", async () => {
    render(<Owner><Child /></Owner>);
    act(() => { ask(TO); screen.getByTestId("rerender").click(); (document.activeElement as HTMLElement).blur(); });
    await frames(45);
    act(() => showChild(true));
    await waitFor(() => expect(screen.getByTestId("target")).toHaveFocus());
  });
  it("focus on an aria-disabled control (the pressed button) stays", async () => {
    render(<Owner><Child /></Owner>);
    act(() => showChild(true));
    screen.getByTestId("busy").focus();
    act(() => { ask(TO); screen.getByTestId("rerender").click(); });
    await frames(3);
    expect(screen.getByTestId("busy")).toHaveFocus();
  });
  it("focus the owner put on another enabled control stays", async () => {
    render(<Owner><Child /></Owner>);
    act(() => showChild(true));
    screen.getByTestId("other").focus();
    act(() => { ask(TO); screen.getByTestId("rerender").click(); });
    await frames(3);
    expect(screen.getByTestId("other")).toHaveFocus();
  });
});
