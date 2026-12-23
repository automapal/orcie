// D108 on the page: relaxed mode per chat. The whole-Orcie switch is the master; the bar shows only when the chat differs
// from the quiet default, says "inactive" for a chat set relaxed while the switch is off, asks before relaxing (D102), and
// only the first owner changes it.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RelaxedChatBar, relaxedLine, wouldRelax, RELAXED_CHAT_TEXT } from "../../src/RelaxedChat";
import { ApiError, relaxedChatOf } from "../../src/api";

const noop = () => undefined;

describe("D108: relaxed per chat", () => {
  it("reads only a well-formed setting, and never relaxed unless said plainly", () => {
    expect(relaxedChatOf({})).toBeUndefined();
    expect(relaxedChatOf({ relaxed: { mode: "weird", effective: true } })).toBeUndefined();
    expect(relaxedChatOf({ relaxed: { mode: "on", effective: "yes", inactive: true } })).toEqual({ mode: "on", effective: false, inactive: true });
  });
  it("lines: quiet default shows nothing; relaxed, inactive and always guarded say so", () => {
    expect(relaxedLine({ mode: "default", effective: false })).toBeUndefined();
    expect(relaxedLine({ mode: "default", effective: true })).toBe(RELAXED_CHAT_TEXT.relaxedDefault);
    expect(relaxedLine({ mode: "on", effective: true })).toBe(RELAXED_CHAT_TEXT.relaxed);
    expect(relaxedLine({ mode: "on", effective: false, inactive: true })).toContain("Inactive: relaxed mode is off for this Orcie");
    expect(relaxedLine({ mode: "off", effective: false })).toBe(RELAXED_CHAT_TEXT.guarded);
  });
  it("asks before relaxing unless the switch is known off", () => {
    expect(wouldRelax({ mode: "off", effective: false }, "default")).toBe(true); // the switch is unknown: ask
    expect(wouldRelax({ mode: "off", effective: false }, "on")).toBe(true);
    expect(wouldRelax({ mode: "default", effective: true }, "off")).toBe(false);
    expect(wouldRelax({ mode: "default", effective: false }, "on")).toBe(false); // the switch is off: nothing relaxes
    expect(wouldRelax({ mode: "on", effective: false, inactive: true }, "default")).toBe(false);
  });
  it("nothing at all in the quiet default", () => {
    const { container } = render(<RelaxedChatBar relaxed={{ mode: "default", effective: false }} canChange onSet={vi.fn()} onSignedOut={noop} />);
    expect(container.innerHTML).toBe("");
  });
  it("guarding a relaxed chat saves straight away", async () => {
    const onSet = vi.fn(async () => undefined);
    render(<RelaxedChatBar relaxed={{ mode: "default", effective: true }} canChange onSet={onSet} onSignedOut={noop} />);
    expect(screen.getByTestId("chat-relaxed-state")).toHaveTextContent("Relaxed here");
    fireEvent.click(screen.getByTestId("chat-relaxed-change"));
    expect(screen.getByTestId("chat-relaxed-save")).toBeDisabled();
    fireEvent.click(screen.getByTestId("chat-relaxed-off"));
    fireEvent.click(screen.getByTestId("chat-relaxed-save"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("off"));
    expect(screen.queryByTestId("chat-relaxed-confirm")).toBeNull();
  });
  it("relaxing a guarded chat asks first with the risk, and says when two-step is needed", async () => {
    const onSet = vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); });
    render(<RelaxedChatBar relaxed={{ mode: "off", effective: false }} canChange onSet={onSet} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("chat-relaxed-change"));
    fireEvent.click(screen.getByTestId("chat-relaxed-default"));
    fireEvent.click(screen.getByTestId("chat-relaxed-save"));
    expect(onSet).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-relaxed-confirm")).toHaveTextContent("Web pages and files");
    expect(screen.getByTestId("chat-relaxed-confirm-why")).toHaveTextContent("makes this chat relaxed whenever relaxed mode is on");
    fireEvent.click(screen.getByTestId("chat-relaxed-confirm-yes"));
    expect(await screen.findByTestId("chat-relaxed-error")).toHaveTextContent("two-step sign-in");
    expect(onSet).toHaveBeenCalledWith("default");
  });
  it("a co-owner reads the line but has no Change", () => {
    render(<RelaxedChatBar relaxed={{ mode: "on", effective: false, inactive: true }} canChange={false} onSet={vi.fn()} onSignedOut={noop} />);
    expect(screen.getByTestId("chat-relaxed-state")).toHaveTextContent("Inactive");
    expect(screen.queryByTestId("chat-relaxed-change")).toBeNull();
  });
});
