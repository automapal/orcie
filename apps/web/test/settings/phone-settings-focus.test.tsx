// #463: on a phone, picking a Settings section hides the list, so focus moves to the section's title, not the page body.
// On a wider screen the list stays and focus stays on the picked row. [automapal-orcie-fe-4]
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import type { SettingsSection } from "../../src/routes";
import { SettingsPage } from "../../src/SettingsPage";

const api = () => ({ authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []) }) as unknown as Api;

function SettingsHarness() {
  const [section, setSection] = useState<SettingsSection | undefined>(undefined);
  return <SettingsPage api={api()} section={section} onSection={setSection} onSignedOut={() => undefined} linkPending={false} />;
}

function setPhone(on: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: (q: string) => ({ matches: on && q === "(max-width: 640px)", media: q, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
}

afterEach(() => { delete (window as { matchMedia?: unknown }).matchMedia; });

describe("phone Settings focus (#463)", () => {
  it("picking a section moves focus to the section's title, not the body or the hidden list row", () => {
    setPhone(true);
    render(<SettingsHarness />);
    expect(document.activeElement).toBe(screen.getByTestId("settings-title"));
    const row = screen.getByTestId("settings-nav-account");
    row.focus();
    fireEvent.click(row);
    const title = screen.getByTestId("settings-title");
    expect(screen.getByTestId("settings-title-section")).toHaveTextContent("Account & sign-in");
    expect(document.activeElement).toBe(title);
    expect(document.activeElement).not.toBe(document.body);
    expect(title).toHaveAttribute("tabindex", "-1");
  });

  it("at a wider width picking a section keeps focus in the list", () => {
    setPhone(false);
    render(<SettingsHarness />);
    const row = screen.getByTestId("settings-nav-system");
    row.focus();
    fireEvent.click(row);
    expect(screen.getByTestId("settings-title-section")).toHaveTextContent("System");
    expect(document.activeElement).toBe(row);
    expect(document.activeElement).not.toBe(screen.getByTestId("settings-title"));
  });
});
