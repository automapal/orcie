// #1444 [automapal-orcie-frontend]: Settings → Notifications lists the channels and a switch saves at once; a failed save puts
// the switch back and says so in an alert tied to it; one press while a save runs sends one request.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { NotificationsSection } from "../../src/NotificationsSection";
import { SettingsPage } from "../../src/SettingsPage";

const channels = [{ id: "inbox", label: "In Orcie", on: true }, { id: "pager", label: "Pager", on: false }];

describe("#1444 NotificationsSection", () => {
  it("lists each channel with a switch, and a press saves it", async () => {
    const set = vi.fn(async (_id: string, on: boolean) => on);
    const api = { notificationChannels: vi.fn(async () => channels), setNotificationChannel: set } as unknown as Api;
    render(<NotificationsSection api={api} onSignedOut={() => undefined} />);
    const inbox = await screen.findByRole("switch", { name: /In Orcie/ });
    const pager = screen.getByRole("switch", { name: /Pager/ });
    expect(inbox).toBeChecked();
    expect(pager).not.toBeChecked();
    await act(async () => { fireEvent.click(pager); });
    expect(set).toHaveBeenCalledWith("pager", true);
    expect(pager).toBeChecked();
  });

  it("a failed save puts the switch back, with an alert that describes it", async () => {
    let fail!: (e: unknown) => void;
    const set = vi.fn(() => new Promise<boolean>((_, rej) => { fail = rej; }));
    const api = { notificationChannels: vi.fn(async () => channels), setNotificationChannel: set } as unknown as Api;
    render(<NotificationsSection api={api} onSignedOut={() => undefined} />);
    const inbox = await screen.findByRole("switch", { name: /In Orcie/ });
    act(() => { fireEvent.click(inbox); });
    expect(inbox).not.toBeChecked();
    expect(inbox).toHaveAttribute("aria-disabled", "true");
    act(() => { fireEvent.click(inbox); }); // dropped while the first save runs
    expect(set).toHaveBeenCalledTimes(1);
    await act(async () => { fail(new ApiError(500, "internal")); });
    expect(inbox).toBeChecked();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("In Orcie couldn't be turned off, so it is still on.");
    expect(inbox).toHaveAttribute("aria-describedby", alert.id);
    expect(inbox).not.toHaveAttribute("aria-disabled");
  });
});

describe("#1444 a scoped owner reaches Notifications", () => {
  it("lists Usage and Notifications only, and opens Notifications", async () => {
    const api = { authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []), usage: vi.fn(async () => ({ people: [], agents: [] })), notificationChannels: vi.fn(async () => channels), setNotificationChannel: vi.fn(async (_id: string, on: boolean) => on) } as unknown as Api;
    render(<SettingsPage scoped section="notifications" api={api} onSignedOut={() => undefined} linkPending={false} onSection={() => undefined} />);
    const nav = screen.getByTestId("settings-nav");
    expect([...nav.querySelectorAll("button")].map((b) => b.getAttribute("data-testid"))).toEqual(["settings-nav-usage", "settings-nav-security", "settings-nav-notifications"]); // #1660 slice 3 [automapal-orcie-fe-2]: and Security
    expect(screen.getByTestId("settings-nav-notifications")).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("switch", { name: /In Orcie/ })).toBeChecked();
    expect(screen.queryByTestId("settings-nav-account")).toBeNull();
  });
});
