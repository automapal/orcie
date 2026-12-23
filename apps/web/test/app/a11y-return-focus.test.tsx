// #463 a11y [automapal-orcie-fe-3]: closing a dialog puts focus back on the control that opened it (WCAG 2.4.3), or on the
// fallback when the opener went with a menu that closed; it never steals focus from a control the user has reached since,
// and StrictMode's quick remount does not bounce focus back out of an open dialog.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReturnFocus, type ReturnFocusTo } from "../../src/modalFocus";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); });

function Dialog({ onClose, fallback }: { onClose: () => void; fallback?: ReturnFocusTo }) {
  useReturnFocus({ fallback: () => fallback?.current });
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  return (
    <div role="dialog" aria-modal="true">
      <button type="button" ref={first} onClick={onClose}>close</button>
    </div>
  );
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

describe("closing a dialog returns focus", () => {
  it("to the control that opened it", async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>open</button>{open ? <Dialog onClose={() => setOpen(false)} /> : null}</>;
    }
    render(<Page />);
    const opener = screen.getByText("open");
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByText("close"));
    fireEvent.click(screen.getByText("close"));
    await flush();
    expect(document.activeElement).toBe(screen.getByText("open"));
  });

  it("to the fallback when the opener closed with it (a menu item)", async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      const manage = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={manage}>manage</button>
          {open ? <Dialog onClose={() => setOpen(false)} fallback={manage} /> : <button type="button" onClick={() => setOpen(true)}>item</button>}
        </>
      );
    }
    render(<Page />);
    const item = screen.getByText("item");
    item.focus();
    fireEvent.click(item);
    expect(document.activeElement).toBe(screen.getByText("close"));
    fireEvent.click(screen.getByText("close"));
    await flush();
    expect(document.activeElement).toBe(screen.getByText("manage"));
  });

  it("does not take focus from a control reached after it closed", async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>open</button>
          <button type="button">elsewhere</button>
          {open ? <Dialog onClose={() => setOpen(false)} /> : null}
        </>
      );
    }
    render(<Page />);
    const opener = screen.getByText("open");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByText("close"));
    const elsewhere = screen.getByText("elsewhere");
    elsewhere.focus();
    await flush();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("stays inside an open dialog under StrictMode's remount", async () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    render(<StrictMode><Dialog onClose={() => undefined} /></StrictMode>);
    await flush();
    expect(document.activeElement).toBe(screen.getByText("close"));
    outside.remove();
  });
});
