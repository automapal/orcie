// D122 part 2 (Author: automapal-frontend-dev): Settings with a sub-nav, one section at a time, each at /settings/<id>.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { formatLocation, parseLocation, SETTINGS_SECTIONS, afterTwoFactor } from "../../src/routes";
import { SECTION_TEXT, SettingsPage } from "../../src/SettingsPage";

const api = () => ({ authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []) }) as unknown as Api;

describe("D122 Settings: addresses", () => {
  it("each section has its own address, and only those", () => {
    for (const s of SETTINGS_SECTIONS) {
      expect(parseLocation(`/settings/${s}`)).toEqual({ kind: "settings", section: s });
      expect(formatLocation({ kind: "settings", section: s })).toBe(`/settings/${s}`);
    }
    expect(parseLocation("/settings")).toEqual({ kind: "settings" });
    expect(parseLocation("/settings/passwords")).toEqual({ kind: "passwords" });
    expect(parseLocation("/settings/two-factor")).toEqual({ kind: "twofa" });
    expect(parseLocation("/settings/nope").kind).toBe("unknown");
    expect(parseLocation("/settings/account/x").kind).toBe("unknown");
    expect(() => formatLocation({ kind: "settings", section: "../x" as never })).toThrow();
  });
  it("back from two-step set-up opens AI providers with the Claude card", () => {
    expect(afterTwoFactor("claude")).toBe("/settings/providers?open=claude");
  });
});

describe("D122 Settings: the sub-nav", () => {
  it("lists the seven sections in order (Export and import only when served, D131), marks the shown one, and shows only its content", () => {
    render(<SettingsPage api={api()} section="system" version={{ version: "0.1.0", build: "abc1234" }} onSignedOut={() => undefined} linkPending={false} onSection={() => undefined} />);
    const nav = screen.getByTestId("settings-nav");
    expect([...nav.querySelectorAll("button")].map((b) => b.querySelector(".settings-nav-label")!.textContent))
      .toEqual(["Account & sign-in", "Sign-in methods", "Security", "Notifications", "AI providers", "Agents", "Skills", "Plugins", "Browser", "Safety", "Connections", "External connections", "Usage", "System"]);
    expect(screen.getByTestId("settings-nav-system")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("settings-nav-account")).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("settings-section-system")).toBeInTheDocument();
    expect(screen.getByTestId("settings-version")).toHaveTextContent("Orcie 0.1.0");
    expect(screen.queryByTestId("google-status")).toBeNull();
    expect(Object.keys(SECTION_TEXT)).toEqual([...SETTINGS_SECTIONS]);
  });
  it("no section shows Account (the list on a phone), and a click asks for the section", () => {
    const onSection = vi.fn();
    render(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} onSection={onSection} />);
    expect(screen.getByTestId("settings-section-account")).toBeInTheDocument();
    expect(screen.getByTestId("settings-page")).toHaveClass("settings-list-only");
    expect(screen.getByTestId("settings-nav-account")).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByTestId("settings-nav-usage"));
    expect(onSection).toHaveBeenCalledWith("usage");
  });
  it("Back from a section goes to the list; from the list, home", () => {
    const onSection = vi.fn(), onBack = vi.fn();
    const { rerender } = render(<SettingsPage api={api()} section="safety" onSignedOut={() => undefined} linkPending={false} onSection={onSection} onBack={onBack} />);
    expect(screen.getByTestId("settings-title-section")).toHaveTextContent("Safety");
    fireEvent.click(screen.getByTestId("back"));
    expect(onSection).toHaveBeenCalledWith(undefined);
    rerender(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} onSection={onSection} onBack={onBack} />);
    expect(screen.queryByTestId("settings-title-section")).toBeNull();
    fireEvent.click(screen.getByTestId("back"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it("the Claude card opening shows AI providers, and moves an old /settings address there", () => {
    const onSection = vi.fn();
    render(<SettingsPage api={api()} claudeOpen onSignedOut={() => undefined} linkPending={false} onSection={onSection} />);
    expect(screen.getByTestId("settings-nav-providers")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("settings-page")).not.toHaveClass("settings-list-only");
    expect(onSection).toHaveBeenCalledWith("providers");
  });
});

// #463: opening Settings moves focus to its title; picking a section afterwards leaves focus where it is (in the list).
describe("Settings focus", () => {
  it("focuses the title on open, once", () => {
    const { rerender } = render(<SettingsPage api={api()} section="account" onSignedOut={() => undefined} linkPending={false} onSection={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByTestId("settings-title"));
    screen.getByTestId("settings-nav-system").focus();
    rerender(<SettingsPage api={api()} section="system" onSignedOut={() => undefined} linkPending={false} onSection={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByTestId("settings-nav-system"));
  });
});
