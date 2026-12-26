// Board #232 [automapal-orcie-fe-4]: each Quick switcher option has a spoken name with separators, in the order shown,
// instead of its spans run together ("Eechoin echoecho").
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickSwitcher, type SwitchItem } from "../../src/QuickSwitcher";
import { setLocale } from "../../src/i18n";

const it_ = (o: Partial<SwitchItem> & Pick<SwitchItem, "key" | "kind" | "label">): SwitchItem => ({ run: vi.fn(), ...o });
const ITEMS = [
  it_({ key: "a", kind: "agent", label: "Echo", sub: "Writer" }),
  it_({ key: "r", kind: "room", label: "design" }),
];
const HIT = it_({ key: "m", kind: "message", label: "Echo", sub: "#echo", snippet: "say echo now", marks: [[4, 8]] });

afterEach(() => act(() => setLocale("en")));

// What a browser reads: the option's text without its aria-hidden parts (the avatar). jsdom's name calculation trims the
// space after each hidden separator and around <mark>, which Chromium keeps; the e2e checks the name Chromium computes.
function spoken(el: HTMLElement): string {
  const c = el.cloneNode(true) as HTMLElement;
  c.querySelectorAll("[aria-hidden=true]").forEach((x) => x.remove());
  return c.textContent ?? "";
}

describe("Quick switcher option names", () => {
  it("joins name, sub and kind with commas, and has no aria-label to drift from the visible text", () => {
    render(<QuickSwitcher items={ITEMS} onClose={() => undefined} />);
    const [agent, room] = screen.getAllByRole("option");
    expect(spoken(agent)).toBe("Echo, Writer, Agent");
    expect(spoken(room)).toBe("design, Room");
    expect(agent).not.toHaveAttribute("aria-label");
  });

  it("a message hit reads name, where, snippet, kind", async () => {
    render(<QuickSwitcher items={[]} onClose={() => undefined} searchMessages={async () => [HIT]} />);
    fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "echo" } });
    const opt = await screen.findByRole("option", {}, { timeout: 2000 });
    expect(spoken(opt)).toBe("Echo, in #echo, say echo now, Message");
  });

  it("uses Chinese words and separators under zh-CN", () => {
    act(() => setLocale("zh-CN"));
    render(<QuickSwitcher items={ITEMS} onClose={() => undefined} />);
    const [agent, room] = screen.getAllByRole("option");
    expect(spoken(agent)).toMatch(/^Echo，Writer，\S+$/);
    expect(spoken(room)).toBe("design，房间");
  });
});
