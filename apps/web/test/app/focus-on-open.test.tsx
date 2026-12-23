// #463: a page's title takes focus once when it opens; focusLost() tells when focus was left nowhere. Author: automapal-orcie-fe-3.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { focusLost, useFocusOnOpen } from "../../src/focusOnOpen";

function Page({ n }: { n: number }) {
  const ref = useFocusOnOpen();
  return <><h1 ref={ref} tabIndex={-1} data-testid="title">Page {n}</h1><button data-testid="b">b</button></>;
}

describe("useFocusOnOpen", () => {
  it("focuses the title on open, and not again on later renders", () => {
    const { rerender } = render(<Page n={1} />);
    expect(document.activeElement).toBe(screen.getByTestId("title"));
    screen.getByTestId("b").focus();
    rerender(<Page n={2} />);
    expect(document.activeElement).toBe(screen.getByTestId("b"));
  });
});

describe("focusLost", () => {
  it("is true on the body or a hidden element, false on a shown one", () => {
    const b = document.createElement("button"); document.body.append(b);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(focusLost()).toBe(true);
    b.focus();
    expect(focusLost()).toBe(false);
    Object.assign(b, { checkVisibility: () => false });
    expect(focusLost()).toBe(true);
    b.remove();
  });
});
