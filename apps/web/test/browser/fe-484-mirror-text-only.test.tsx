// @vitest-environment jsdom
// #484 5b (Q99) [automapal-orcie-fe], base b622e74c2: an active mirror's text-only composer says files can't be sent
// from a shared room (mirror-text-only); with no composer (an ended room, or none given) the line is absent.
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MirrorBar } from "../../src/MirrorBar";
import { setLocale } from "../../src/i18n";

const active = { hostOrg: "Acme", hostActivity: [], state: "active" as const, agents: [] };
afterEach(() => { cleanup(); act(() => setLocale("en")); });

describe.each([
  ["en", "Text only: files can't be sent from a shared room."],
  ["zh-CN", "仅限文字：不能从共享房间发送文件。"],
] as const)("mirror-text-only (%s)", (lang, text) => {
  it("shows under an active mirror's message box", () => {
    act(() => setLocale(lang));
    render(<MirrorBar mirror={active} composer={<textarea aria-label="Message" />} />);
    const note = screen.getByTestId("mirror-text-only");
    expect(note).toHaveTextContent(text);
    expect(note.closest(".mirror-composer")?.querySelector("textarea")).toBeTruthy();
  });
  it("is absent without a message box and on an ended room", () => {
    act(() => setLocale(lang));
    const { unmount } = render(<MirrorBar mirror={active} />);
    expect(screen.queryByTestId("mirror-text-only")).toBeNull();
    unmount();
    render(<MirrorBar mirror={{ ...active, state: "ended" }} composer={<textarea aria-label="Message" />} />);
    expect(screen.queryByTestId("mirror-text-only")).toBeNull();
  });
});
