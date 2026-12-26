// @vitest-environment jsdom
// QA-1 of #1337 [automapal-orcie-fe-4] (lead #478): 1) a 403 cannot_send on Stop, Pause or Resume moves focus to the read-only
// note that replaces the pressed button, not to the body (a note shown from the start takes no focus); 2) the managed-done
// status stays in the accessibility tree while empty (no display:none), so its first text is read out. In en and zh-CN.
// Each case fails on ae067e68.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { ManagedControls } from "../../src/ManagedControls";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

const AGENT = { id: "a1", name: "Scout" };
const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
/** The declarations of every rule whose selector names .managed-done. */
const doneRules = [...css.matchAll(/([^{}]*\.managed-done[^{}]*)\{([^}]*)\}/g)].map((m) => m[2]);

describe.each(["en", "zh-CN"] as const)("managed controls QA-1 (%s)", (locale) => {
  it.each(["stop", "pause", "resume"] as const)("a read-only refusal on %s moves focus to the note", async (what) => {
    act(() => setLocale(locale));
    const refuse = async () => { throw new ApiError(403, "cannot_send"); };
    const props = { agent: AGENT, readOnly: false, onStop: vi.fn(refuse), onPause: vi.fn(refuse), onReadOnly: vi.fn(), onSignedOut: vi.fn() };
    const view = render(<ManagedControls {...props} />);
    const b = screen.getByTestId(`managed-${what}`);
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(props.onReadOnly).toHaveBeenCalledTimes(1));
    view.rerender(<ManagedControls {...props} readOnly />);
    const note = screen.getByTestId("managed-read-only");
    expect(note).toHaveTextContent(t("managed.readOnly", { name: "Scout" }));
    expect(note).toHaveAttribute("tabindex", "-1");
    expect(note).toHaveFocus();
  });

  it("a note shown from the start takes no focus", () => {
    act(() => setLocale(locale));
    render(<ManagedControls agent={AGENT} readOnly onStop={vi.fn()} onPause={vi.fn()} onReadOnly={vi.fn()} onSignedOut={vi.fn()} />);
    expect(screen.getByTestId("managed-read-only")).not.toHaveFocus();
  });

  it("the done status is mounted while empty and no rule hides it", async () => {
    act(() => setLocale(locale));
    render(<ManagedControls agent={AGENT} readOnly={false} onStop={vi.fn(async () => true)} onPause={vi.fn(async () => true)} onReadOnly={vi.fn()} onSignedOut={vi.fn()} />);
    const status = screen.getByRole("status");
    expect(status).toBe(screen.getByTestId("managed-done"));
    expect(status).toBeEmptyDOMElement();
    expect(doneRules.length).toBeGreaterThan(0);
    for (const d of doneRules) expect(d).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/);
    fireEvent.click(screen.getByTestId("managed-stop"));
    await waitFor(() => expect(status).toHaveTextContent(t("managed.done.stop", { name: "Scout" })));
  });
});
