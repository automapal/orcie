// #1660 slice 3 [automapal-orcie-fe-2]: Settings → Security, the device list (docs/design/d1660-sessions.md §4). Each person
// sees their own sessions from GET /api/me/sessions: the browser, how they signed in, when, when last active, and the IP or
// network, with this device marked. Sign out of one device is a two-step confirm that sends one DELETE /api/me/sessions/:id
// for that row alone; the other rows stay. Signing out this device takes the page to sign-in.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, SignedOutError, type MySession } from "../../src/api";
import { DevicesSection, shownAddress } from "../../src/DevicesSection";
import { listedSections } from "../../src/SettingsPage";
import { SETTINGS_SECTIONS } from "../../src/routes";
import { setLocale, t } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); });

const HOUR = 3600_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const ROWS: MySession[] = [
  { id: "sess_this_device_0001", device: "Firefox on Linux", source: "password", createdAt: iso(48 * HOUR), lastUsedAt: iso(0), ip: "192.168.1.20", network: "lan", current: true },
  { id: "sess_phone_device_0002", device: "Safari on iPhone", source: "acme--sso", sourceLabel: "Acme SSO", createdAt: iso(72 * HOUR), lastUsedAt: iso(3 * HOUR), ip: "2001:db8:abcd:12:1:2:3:4", current: false },
  { id: "sess_laptop_device_003", device: "Chrome on macOS", source: "mystery", createdAt: iso(200 * HOUR), lastUsedAt: iso(30 * HOUR), ip: "100.64.3.7", network: "vpn", current: false },
];

function fakeApi(rows: MySession[] = ROWS, out: (id: string) => Promise<void> = async () => undefined) {
  return { mySessions: vi.fn(async () => rows), signOutDevice: vi.fn(out) } as unknown as Api & { mySessions: ReturnType<typeof vi.fn>; signOutDevice: ReturnType<typeof vi.fn> };
}
const row = (id: string) => screen.getAllByTestId("device").find((r) => r.dataset.id === id)!;

describe("Api: own sessions", () => {
  function api(body: unknown, status = 200) {
    const calls: [string, string][] = [];
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      if (String(u) === "/api/session") return new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" }), { status: 200, headers: { "content-type": "application/json" } });
      calls.push([i?.method ?? "GET", String(u)]);
      return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });
    return { api: new Api({ fetch: f as unknown as typeof fetch }), calls };
  }
  it("mySessions reads GET /api/me/sessions and drops rows of another shape", async () => {
    const { api: a, calls } = api({ sessions: [...ROWS, { ...ROWS[1], id: "../x" }, { ...ROWS[1], id: "sess_no_current_xxxx", current: "yes" }, { id: "sess_bare_minimum_xx", device: "", source: "legacy", sourceLabel: null, ip: null, network: null, createdAt: ROWS[0]!.createdAt, lastUsedAt: ROWS[0]!.lastUsedAt, current: false }] });
    const got = await a.mySessions();
    expect(calls).toEqual([["GET", "/api/me/sessions"]]);
    expect(got.map((s) => s.id)).toEqual([...ROWS.map((s) => s.id), "sess_bare_minimum_xx"]);
    expect(got[0]).toEqual(ROWS[0]);
    expect(got.at(-1)).toEqual({ id: "sess_bare_minimum_xx", source: "legacy", createdAt: ROWS[0]!.createdAt, lastUsedAt: ROWS[0]!.lastUsedAt, current: false });
  });
  it("mySessions also takes a bare array (§4)", async () => {
    const { api: a } = api(ROWS);
    expect((await a.mySessions()).length).toBe(3);
  });
  it("signOutDevice sends DELETE /api/me/sessions/:id; a malformed id sends nothing", async () => {
    const { api: a, calls } = api(undefined, 204);
    await a.session();
    await a.signOutDevice("sess_phone_device_0002");
    expect(calls).toEqual([["DELETE", "/api/me/sessions/sess_phone_device_0002"]]);
    await expect(a.signOutDevice("../me")).rejects.toThrow();
    expect(calls.length).toBe(1);
  });
});

describe("shownAddress", () => {
  it("shows IPv4 as is and IPv6 as its /64", () => {
    expect(shownAddress("192.168.1.20")).toBe("192.168.1.20");
    expect(shownAddress("2001:db8:abcd:12:1:2:3:4")).toBe("2001:db8:abcd:12::/64");
    expect(shownAddress("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(shownAddress("::ffff:10.0.0.5")).toBe("10.0.0.5");
    expect(shownAddress("2001:db8:abcd:12::/64")).toBe("2001:db8:abcd:12::/64");
    expect(shownAddress(undefined)).toBeUndefined();
    expect(shownAddress("not an ip<script>")).toBeUndefined();
  });
});

describe("Settings lists Security for every session", () => {
  it("owner, scoped owner and member", () => {
    expect(SETTINGS_SECTIONS).toContain("security");
    expect(listedSections({})).toContain("security");
    expect(listedSections({ scoped: true })).toEqual(["usage", "security", "notifications"]);
    expect(listedSections({ member: true })).toEqual(["security", "notifications"]);
  });
});

describe.each(["en", "zh-CN"] as const)("Settings → Security devices (%s)", (lang) => {
  it("lists each device with its browser, sign-in, last active and IP or network; this device is marked", async () => {
    act(() => setLocale(lang));
    render(<DevicesSection api={fakeApi()} onSignedOut={() => undefined} />);
    const list = await screen.findByTestId("devices-list");
    expect(list).toHaveAccessibleName(t("devices.heading"));
    expect(screen.getAllByTestId("device").map((r) => r.dataset.id)).toEqual(ROWS.map((s) => s.id));
    const me = row(ROWS[0]!.id);
    expect(me).toHaveAttribute("data-current", "true");
    expect(within(me).getByTestId("device-name")).toHaveTextContent("Firefox on Linux");
    expect(within(me).getByTestId("device-current")).toHaveTextContent(t("devices.current"));
    expect(within(me).getByTestId("device-source")).toHaveTextContent(t("devices.source.password"));
    expect(within(row(ROWS[1]!.id)).getByTestId("device-source")).toHaveTextContent("Acme SSO");
    expect(within(row(ROWS[2]!.id)).getByTestId("device-source")).toHaveTextContent(t("devices.signedIn", { when: "" }).trim());
    expect(within(row(ROWS[2]!.id)).getByTestId("device-source")).not.toHaveTextContent("mystery");
    expect(within(me).getByTestId("device-active")).toHaveTextContent(t("devices.activeNow"));
    expect(within(me).getByTestId("device-ip")).toHaveTextContent("192.168.1.20");
    expect(within(me).getByTestId("device-ip")).toHaveTextContent(t("devices.network.lan"));
    const phone = row(ROWS[1]!.id);
    expect(phone).toHaveAttribute("data-current", "false");
    expect(within(phone).queryByTestId("device-current")).toBeNull();
    expect(within(phone).getByTestId("device-ip")).toHaveTextContent("2001:db8:abcd:12::/64");
    expect(within(phone).getByTestId("device-ip")).not.toHaveTextContent("1:2:3:4");
    expect(within(phone).getByTestId("device-active")).not.toHaveTextContent(t("devices.activeNow"));
    expect(within(row(ROWS[2]!.id)).getByTestId("device-ip")).toHaveTextContent(t("devices.network.tailnet"));
  });

  it("sign out of one device asks first, then sends one DELETE for that row and leaves the others", async () => {
    act(() => setLocale(lang));
    let finish: () => void = () => undefined;
    const api = fakeApi(ROWS, () => new Promise<void>((r) => { finish = r; }));
    const onSignedOut = vi.fn();
    render(<DevicesSection api={api} onSignedOut={onSignedOut} />);
    await screen.findByTestId("devices-list");
    const phone = row(ROWS[1]!.id);
    fireEvent.click(within(phone).getByTestId("device-signout"));
    expect(api.signOutDevice).not.toHaveBeenCalled();
    expect(within(phone).getByRole("group")).toHaveAccessibleName(t("devices.signout.ask", { device: "Safari on iPhone" }));
    expect(within(phone).getByTestId("device-signout-cancel")).toHaveFocus();
    const yes = within(phone).getByTestId("device-signout-confirm");
    await act(async () => { fireEvent.click(yes); fireEvent.click(yes); });
    expect(api.signOutDevice).toHaveBeenCalledTimes(1);
    expect(api.signOutDevice).toHaveBeenCalledWith(ROWS[1]!.id);
    expect(yes).toHaveAttribute("aria-disabled", "true");
    await act(async () => { finish(); });
    await waitFor(() => expect(screen.getAllByTestId("device").map((r) => r.dataset.id)).toEqual([ROWS[0]!.id, ROWS[2]!.id]));
    expect(screen.getByTestId("devices-note")).toHaveTextContent(t("devices.signout.done", { device: "Safari on iPhone" }));
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("Cancel and Escape send nothing and bring back the button", async () => {
    act(() => setLocale(lang));
    const api = fakeApi();
    render(<DevicesSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("devices-list");
    const laptop = row(ROWS[2]!.id);
    fireEvent.click(within(laptop).getByTestId("device-signout"));
    fireEvent.click(within(laptop).getByTestId("device-signout-cancel"));
    await waitFor(() => expect(within(laptop).getByTestId("device-signout")).toHaveFocus());
    fireEvent.click(within(laptop).getByTestId("device-signout"));
    fireEvent.keyDown(within(laptop).getByTestId("device-signout-cancel"), { key: "Escape" });
    await waitFor(() => expect(within(laptop).getByTestId("device-signout")).toHaveFocus());
    expect(api.signOutDevice).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("device").length).toBe(3);
  });

  it("signing out this device asks in its own words and then goes to sign-in", async () => {
    act(() => setLocale(lang));
    const api = fakeApi();
    const onSignedOut = vi.fn();
    render(<DevicesSection api={api} onSignedOut={onSignedOut} />);
    await screen.findByTestId("devices-list");
    const me = row(ROWS[0]!.id);
    fireEvent.click(within(me).getByTestId("device-signout"));
    expect(within(me).getByRole("group")).toHaveAccessibleName(t("devices.signout.askSelf"));
    await act(async () => { fireEvent.click(within(me).getByTestId("device-signout-confirm")); });
    expect(api.signOutDevice).toHaveBeenCalledWith(ROWS[0]!.id);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it("a failed sign-out keeps the row and says so; a 404 drops the row (already gone)", async () => {
    act(() => setLocale(lang));
    const api = fakeApi(ROWS, async (id) => { throw new ApiError(id === ROWS[1]!.id ? 500 : 404); });
    render(<DevicesSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("devices-list");
    fireEvent.click(within(row(ROWS[1]!.id)).getByTestId("device-signout"));
    await act(async () => { fireEvent.click(within(row(ROWS[1]!.id)).getByTestId("device-signout-confirm")); });
    expect(await screen.findByTestId("devices-error")).toHaveAttribute("role", "alert");
    expect(screen.getAllByTestId("device").length).toBe(3);
    fireEvent.click(within(row(ROWS[2]!.id)).getByTestId("device-signout"));
    await act(async () => { fireEvent.click(within(row(ROWS[2]!.id)).getByTestId("device-signout-confirm")); });
    await waitFor(() => expect(screen.getAllByTestId("device").map((r) => r.dataset.id)).toEqual([ROWS[0]!.id, ROWS[1]!.id]));
    expect(screen.getByTestId("devices-note")).toHaveTextContent(t("devices.signout.gone"));
  });

  it("a failed load says so with Try again; a signed-out load goes to sign-in", async () => {
    act(() => setLocale(lang));
    let fail = true;
    const api = { mySessions: vi.fn(async () => { if (fail) throw new ApiError(500); return ROWS; }), signOutDevice: vi.fn() } as unknown as Api;
    render(<DevicesSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("devices-load-error")).toHaveAttribute("role", "alert");
    fail = false;
    await act(async () => { fireEvent.click(screen.getByTestId("devices-retry")); });
    expect(await screen.findByTestId("devices-list")).toBeInTheDocument();
    const onSignedOut = vi.fn();
    const out = { mySessions: vi.fn(async () => { throw new SignedOutError(); }), signOutDevice: vi.fn() } as unknown as Api;
    render(<DevicesSection api={out} onSignedOut={onSignedOut} />);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});

describe("devices i18n", () => {
  it("every devices.* key and the section's label are in both catalogs, in their own words", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("devices.") || k.startsWith("settings.section.security"));
    expect(keys.length).toBeGreaterThan(10);
    for (const k of keys) {
      expect((zh as unknown as Record<string, string>)[k], k).toBeTruthy();
      expect((zh as unknown as Record<string, string>)[k], k).not.toBe((en as unknown as Record<string, string>)[k]);
      expect(`${(en as unknown as Record<string, string>)[k]} ${(zh as unknown as Record<string, string>)[k]}`, k).not.toMatch(/connector|连接器/i);
    }
  });
});
