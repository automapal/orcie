// @vitest-environment jsdom
// #484 gap 5b (Q99) [automapal-orcie-fe-3]: the mirror's message box is text only (D105), and the page says so: a visible note
// under the box, which also describes the box for screen readers, in en and zh-CN. An ended mirror has no box and no note.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MIRROR_TEXT_ONLY_ID, MirrorBar } from "../../src/MirrorBar";
import { MessageBox } from "../../src/MessageBox";
import { catalogs, setLocale } from "../../src/i18n";

const active = { hostOrg: "Acme", hostActivity: [], state: "active" as const, agents: [] };
const box = () => <MessageBox onSend={() => {}} testIdPrefix="mirror-composer" describedBy={MIRROR_TEXT_ONLY_ID} />;
afterEach(() => { cleanup(); setLocale("en"); });

describe("#484 5b: the mirror says files can't be sent", () => {
  it("shows the note under the box, and the box is described by it (with the keys hint)", () => {
    render(<MirrorBar mirror={active} composer={box()} />);
    const note = screen.getByTestId("mirror-text-only");
    expect(note.textContent).toBe("You can send text here, but not files.");
    const input = screen.getByTestId("mirror-composer-input");
    const ids = (input.getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids).toContain(note.id);
    expect(ids).toContain("mirror-composer-keys");
    expect(screen.queryByTestId("mirror-composer-attach")).toBeNull();
    // Not a live region: it must not be re-read with the status line.
    expect(note.closest("[role=status], [aria-live]")).toBeNull();
  });
  it("zh-CN has its own words", () => {
    setLocale("zh-CN");
    render(<MirrorBar mirror={active} composer={box()} />);
    expect(screen.getByTestId("mirror-text-only").textContent).toBe(catalogs["zh-CN"]["mirror.textOnly"]);
    expect(catalogs["zh-CN"]["mirror.textOnly"]).not.toBe(catalogs.en["mirror.textOnly"]);
  });
  it("an ended mirror has no box and no note", () => {
    render(<MirrorBar mirror={{ ...active, state: "ended", ended: "left" }} composer={box()} />);
    expect(screen.queryByTestId("mirror-text-only")).toBeNull();
  });
});
