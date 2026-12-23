import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { SettingsPage } from "../../src/SettingsPage";
import { parseVersion, versionText } from "../../src/api";
import { Sidebar } from "../../src/Sidebar";

// Owner's request: the UI shows which version is running.
describe("version", () => {
  it("reads the version and the commit from /api/status, and nothing that doesn't look right", () => {
    expect(parseVersion({ version: "0.0.53", build: "0.0.53+0d41ba1" })).toEqual({ version: "0.0.53", build: "0d41ba1" });
    expect(parseVersion({ version: "0.0.53", build: "dev" })).toEqual({ version: "0.0.53" });
    expect(parseVersion({ version: "dev", build: "dev+ca34a998d5bc9e96699f716f8cc830756b8ebb54" })).toEqual({ version: "dev", build: "ca34a99" });
    expect(versionText({ version: "dev", build: "ca34a99" })).toBe("Orcie development build (ca34a99)");
    for (const s of [{ version: "0.0.0", build: "dev" }, { version: "<b>1</b>" }, { version: 5 }, { version: "dev", build: "dev+<x>" }, {}, undefined]) expect(parseVersion(s as never)).toBeUndefined();
    expect(versionText({ version: "0.0.53", build: "0d41ba1" })).toBe("Orcie 0.0.53 (0d41ba1)");
  });
  it("the top left shows the version beside the name, with the full build as its tooltip; none known, nothing", () => {
    const { unmount } = render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} version={{ version: "0.0.78", build: "f46f4b7" }} />);
    const v = screen.getByTestId("top-version");
    expect(v.textContent).toBe("0.0.78");
    expect(v.getAttribute("title")).toBe("Orcie 0.0.78 (f46f4b7)");
    unmount();
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.queryByTestId("top-version")).toBeNull();
  });
  it("the Account menu shows it at the bottom; with none known it shows nothing", () => {
    const { unmount } = render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} version={{ version: "0.0.53", build: "0d41ba1" }} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(screen.getByTestId("app-version").textContent).toBe("Orcie 0.0.53 (0d41ba1)");
    unmount();
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(screen.queryByTestId("app-version")).toBeNull();
  });
  it("Settings > About: nothing while loading, the version once known, 'Version unknown.' only when the call failed", () => {
    const api = { authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []) } as unknown as Api;
    const { rerender } = render(<SettingsPage api={api} section="system" onSignedOut={() => undefined} linkPending={false} />);
    expect(screen.getByTestId("settings-version").textContent).toBe("");
    rerender(<SettingsPage api={api} section="system" version={{ version: "0.0.54", build: "6476cab" }} onSignedOut={() => undefined} linkPending={false} />);
    expect(screen.getByTestId("settings-version").textContent).toBe("Orcie 0.0.54 (6476cab).");
    rerender(<SettingsPage api={api} section="system" version={null} onSignedOut={() => undefined} linkPending={false} />);
    expect(screen.getByTestId("settings-version").textContent).toBe("Version unknown.");
  });
});

describe("Settings > Account: the cloud line on a phone", () => {
  it("has one line-break chance before each dot, and the same words", () => {
    const api = { authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []) } as unknown as Api;
    render(<SettingsPage api={api} account={{ me: { email: "owner@example.com", role: "owner" }, cloud: { name: "demo-orcie.user.orcie.automapal.com", email: "owner@example.com", linked: true, nameState: "active" } }} onSignedOut={() => undefined} linkPending={false} />);
    const line = screen.getByTestId("settings-cloud");
    expect(line.textContent).toBe("Connected as demo-orcie.user.orcie.automapal.com with o\u2022\u2022\u2022@example.com");
    expect(line.querySelectorAll("wbr").length).toBe(line.textContent!.split(".").length - 1);
    expect(line.querySelector("wbr")!.nextSibling?.textContent?.startsWith(".user")).toBe(true);
  });
});

describe("Settings > Account: the Google account is masked everywhere (D99, lead)", () => {
  it("Owner, the signed-in line and the cloud line show it masked, never in full", () => {
    const api = { authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []) } as unknown as Api;
    render(<SettingsPage api={api} account={{ me: { email: "ann@example.com", role: "owner" }, owner: { email: "ann@example.com" }, cloud: { name: "ann.user.orcie.automapal.com", email: "ann@example.com", linked: true, account: "ann@example.com", nameState: "active" } }} onSignedOut={() => undefined} linkPending={false} />);
    expect(screen.getByTestId("settings-owner").textContent).toBe("Owner: a\u2022\u2022\u2022@example.com");
    expect(screen.getByTestId("settings-signed-in").textContent).toContain("a\u2022\u2022\u2022@example.com");
    expect(screen.getByTestId("settings-account").textContent).not.toContain("ann@example.com");
  });
});
