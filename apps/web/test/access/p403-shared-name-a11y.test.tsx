// @vitest-environment jsdom
// #403 [automapal-orcie-fe-4]: "Your name in shared rooms" by keyboard and screen reader. Escape puts the stored name back
// (and leaves an Escape something else already handled alone, via busy.ts onEscape); a refusal is tied to the name field,
// which takes focus back; "Saved" is read out from a status region that was already in the page.
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { SharedNameSection, SHARED_NAME_TEXT } from "../../src/SharedNameSection";
import { Api, ApiError } from "../../src/api";
import { onEscape } from "../../src/busy";

const fake = (over: Partial<Record<"sharedName" | "setSharedName", unknown>>) => ({ sharedName: vi.fn().mockResolvedValue("Sam"), setSharedName: vi.fn(), ...over }) as unknown as Api;
const field = async () => await screen.findByTestId("shared-name-input") as HTMLInputElement;

describe("#403 busy.ts onEscape", () => {
  it("leaves an Escape that something inside already handled", () => {
    const close = vi.fn();
    const ev = (prevented: boolean) => ({ key: "Escape", defaultPrevented: prevented, preventDefault: vi.fn() }) as unknown as ReactKeyboardEvent;
    const done = ev(true);
    onEscape(close)(done);
    expect(close).not.toHaveBeenCalled();
    expect(done.preventDefault).not.toHaveBeenCalled();
    const fresh = ev(false);
    onEscape(close)(fresh);
    expect(close).toHaveBeenCalledTimes(1);
    expect(fresh.preventDefault).toHaveBeenCalled();
  });
});

describe("#403 Your name in shared rooms", () => {
  it("Escape in a changed name puts the stored one back and keeps focus there", async () => {
    render(<SharedNameSection api={fake({})} onSignedOut={vi.fn()} />);
    const input = await field();
    input.focus();
    fireEvent.change(input, { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("shared-name-long")).toBeTruthy();
    const handled = !fireEvent.keyDown(input, { key: "Escape" });
    expect(handled).toBe(true);
    expect(input.value).toBe("Sam");
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByTestId("shared-name-long")).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("Escape in an unchanged name, or one already handled, is left for the page", async () => {
    render(<SharedNameSection api={fake({})} onSignedOut={vi.fn()} />);
    const input = await field();
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true); // not prevented: an outer panel may close
    fireEvent.change(input, { target: { value: "Alex" } });
    const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    ev.preventDefault();
    input.dispatchEvent(ev);
    expect(input.value).toBe("Alex");
  });

  it("a refusal marks the name invalid, describes it with the reason, and focus goes back to the name", async () => {
    const set = vi.fn().mockRejectedValue(new ApiError(400, "bad_name"));
    render(<SharedNameSection api={fake({ setSharedName: set })} onSignedOut={vi.fn()} />);
    const input = await field();
    fireEvent.change(input, { target: { value: "sam@example.org" } });
    const save = screen.getByTestId("shared-name-save");
    save.focus();
    fireEvent.click(save);
    const note = await screen.findByTestId("shared-name-note");
    expect(note.textContent).toBe(SHARED_NAME_TEXT.bad);
    expect(note.getAttribute("role")).toBe("alert");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual(["shared-name-help", note.id]);
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "Sam S" } });
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(input.getAttribute("aria-describedby")).toBe("shared-name-help");
  });

  it("'Saved' fills a status region that was in the page before the save", async () => {
    let answer: (v: string) => void = () => {};
    const set = vi.fn(() => new Promise<string>((r) => { answer = r; }));
    render(<SharedNameSection api={fake({ setSharedName: set })} onSignedOut={vi.fn()} />);
    const input = await field();
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    fireEvent.change(input, { target: { value: "Alex" } });
    fireEvent.click(screen.getByTestId("shared-name-save"));
    await act(async () => { answer("Alex"); });
    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe(SHARED_NAME_TEXT.saved);
    expect(screen.getByTestId("shared-name-note")).toBe(region);
    await waitFor(() => expect(document.activeElement).toBe(input));
  });
});
