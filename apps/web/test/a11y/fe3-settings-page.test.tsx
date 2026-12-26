// [automapal-orcie-fe-3] Lead #321: the a11y pass on SettingsPage, in English and Chinese. Back from a section on a phone
// puts focus on that section's row (not on Back, which then leaves Settings), a row is named by its label and described by
// its hint, and a saved note lands in a status region that was already there.
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import type { SettingsSection } from "../../src/routes";
import { SECTION_TEXT, SettingsPage } from "../../src/SettingsPage";

const people = (linked: () => boolean) => vi.fn(async () => [{ id: "owner", googleLinked: linked() }]);
const api = () => ({ authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []) }) as unknown as Api;

function Harness({ a = api() }: { a?: Api }) {
  const [section, setSection] = useState<SettingsSection | undefined>(undefined);
  return <SettingsPage api={a} section={section} onSection={setSection} onBack={() => undefined} onSignedOut={() => undefined} linkPending={false} />;
}
function setPhone(on: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: (q: string) => ({ matches: on && q === "(max-width: 640px)", media: q, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
}
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); delete (window as { matchMedia?: unknown }).matchMedia; });

describe.each(["en", "zh-CN"] as const)("SettingsPage a11y (%s)", (locale) => {
  it("on a phone, Back from a section focuses that section's row, and Back there is the way out", () => {
    act(() => setLocale(locale));
    setPhone(true);
    render(<Harness />);
    for (const id of ["account", "system"] as const) {
      fireEvent.click(screen.getByTestId(`settings-nav-${id}`));
      expect(document.activeElement).toBe(screen.getByTestId("settings-title"));
      fireEvent.click(screen.getByTestId("back"));
      expect(screen.queryByTestId("settings-title-section")).toBeNull();
      expect(document.activeElement).toBe(screen.getByTestId(`settings-nav-${id}`));
    }
  });
  it("on a wide screen, picking a section leaves focus on its row", () => {
    act(() => setLocale(locale));
    setPhone(false);
    render(<Harness />);
    const row = screen.getByTestId("settings-nav-usage");
    row.focus();
    fireEvent.click(row);
    expect(document.activeElement).toBe(row);
    expect(row).toHaveAttribute("aria-current", "page");
  });
  it("each row is named by its label alone and described by its hint", () => {
    act(() => setLocale(locale));
    render(<Harness />);
    for (const id of ["account", "providers", "system"] as const) {
      const row = screen.getByTestId(`settings-nav-${id}`);
      expect(row).toHaveAccessibleName(SECTION_TEXT[id].label);
      expect(row).toHaveAccessibleDescription(SECTION_TEXT[id].hint);
    }
    expect(screen.getByRole("button", { name: SECTION_TEXT.account.label })).toBe(screen.getByTestId("settings-nav-account"));
  });
  it("a saved note is put into a status region that was there before it", async () => {
    act(() => setLocale(locale));
    let linked = true;
    const a = { authMethods: vi.fn(async () => ({ google: true })), people: people(() => linked), unlinkGoogle: vi.fn(async () => { linked = false; }) } as unknown as Api;
    render(<SettingsPage api={a} onSignedOut={() => undefined} linkPending={false} />);
    const unlink = await screen.findByTestId("google-unlink");
    const regions = screen.getAllByRole("status");
    const added: Node[] = [];
    const watch = new MutationObserver((ms) => { for (const m of ms) added.push(...m.addedNodes); });
    for (const r of regions) watch.observe(r, { childList: true, subtree: true });
    fireEvent.click(unlink);
    const note = await screen.findByTestId("settings-note");
    watch.disconnect();
    const region = note.closest("[role=status]")!;
    expect(regions).toContain(region);
    expect(added).toContain(note);
    expect(note).toHaveTextContent(/\S/);
  });
  it("a failed link is an alert", async () => {
    act(() => setLocale(locale));
    render(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} linkFailed />);
    await waitFor(() => expect(screen.getByTestId("settings-note")).toHaveAttribute("role", "alert"));
  });
});
