// #1661 slice 3 [automapal-orcie-fe-2]: Settings → External connections (docs/design/d1661-external-registry.md §5). One row per
// device from GET /api/external/devices: name, agent, client version with an "Update available" badge, online or offline with the
// reason, last seen as relative time. Each row opens to its sessions; "Show more" pages with the opaque cursor. No action buttons.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, SignedOutError } from "../../src/api";
import type { ExternalDeviceItem } from "../../src/contract";
import { EXTERNAL_DEVICE_ITEM_KEYS } from "../../src/contract";
import { ExternalDevicesSection } from "../../src/ExternalDevicesSection";
import { externalDevicesPageOf, type ExternalDevicesPage } from "../../src/externalDevices";
import { listedSections } from "../../src/SettingsPage";
import { SETTINGS_SECTIONS } from "../../src/routes";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); });

const HOUR = 3600_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const dev = (over: Partial<ExternalDeviceItem> & { deviceId: string }): ExternalDeviceItem => ({
  name: "Build box", agentId: "agent_ext_1", agentName: "Codex helper", clientVersion: "1.4.0", updateAvailable: false, state: "online",
  lastSeenAt: iso(0), firstSeenAt: iso(48 * HOUR), adapters: [{ name: "codex", output: "text" }], sessions: [], ...over,
});
const A = dev({ deviceId: "dev_a", name: "Build box", updateAvailable: true, sessions: [
  { conversationId: "conv_1", conversationTitle: "Release notes", adapter: "codex", lastClaimAt: iso(2 * HOUR) },
  { conversationId: "conv_2", conversationTitle: "", adapter: "claude", lastClaimAt: null },
] });
const B = dev({ deviceId: "dev_b", name: "Laptop", state: "offline", offlineReason: "token_revoked", lastSeenAt: iso(3 * HOUR) });
const C = dev({ deviceId: "dev_c", name: "", clientVersion: "", updateAvailable: true, state: "offline", lastSeenAt: iso(30 * HOUR) });

function fakeApi(pages: Record<string, ExternalDevicesPage | Error>) {
  const externalDevices = vi.fn(async (cursor?: string) => {
    const p = pages[cursor ?? ""];
    if (!p) throw new ApiError(400);
    if (p instanceof Error) throw p;
    return p;
  });
  return { externalDevices } as unknown as Api & { externalDevices: typeof externalDevices };
}
const row = (id: string) => screen.getAllByTestId("external-device").find((r) => r.dataset.id === id)!;

describe("Api: external devices", () => {
  function api(body: unknown, status = 200) {
    const calls: string[] = [];
    const f = vi.fn(async (u: RequestInfo | URL) => {
      calls.push(String(u));
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });
    return { api: new Api({ fetch: f as unknown as typeof fetch }), calls };
  }
  it("reads GET /api/external/devices, then the cursor the last page gave", async () => {
    const { api: a, calls } = api({ items: [A], nextCursor: "c:2~x" });
    expect(await a.externalDevices()).toEqual({ items: [A], nextCursor: "c:2~x" });
    await a.externalDevices("c:2~x");
    expect(calls).toEqual(["/api/external/devices", "/api/external/devices?cursor=c%3A2~x"]);
  });
  it("keeps an opaque base64 cursor with + / = and sends it back encoded", async () => {
    const { api: a, calls } = api({ items: [A], nextCursor: "eyJ0Ijo+MX0/a==" });
    expect((await a.externalDevices()).nextCursor).toBe("eyJ0Ijo+MX0/a==");
    await a.externalDevices("eyJ0Ijo+MX0/a==");
    expect(calls[1]).toBe("/api/external/devices?cursor=eyJ0Ijo%2BMX0%2Fa%3D%3D");
  });
  it("a 404 is an ApiError the section reads as not served", async () => {
    const { api: a } = api({ error: "not_found" }, 404);
    await expect(a.externalDevices()).rejects.toMatchObject({ status: 404 });
  });
});

describe("externalDevicesPageOf: the closed item shape", () => {
  it("keeps only the contract's keys", () => {
    const got = externalDevicesPageOf({ items: [{ ...A, token: "secret", extra: 1, sessions: [{ ...A.sessions[0], peer: "x" }] }] });
    expect(Object.keys(got.items[0]!).every((k) => (EXTERNAL_DEVICE_ITEM_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(got.items[0]).not.toHaveProperty("token");
    expect(got.items[0]!.sessions[0]).toEqual(A.sessions[0]);
  });
  it("leaves out malformed items, sessions and cursors; cleans names; drops an unknown reason", () => {
    const got = externalDevicesPageOf({
      items: [
        { ...A, deviceId: "../x" }, { ...A, state: "busy" }, { ...A, updateAvailable: "yes" }, { ...A, lastSeenAt: "soon" }, "nope",
        { ...B, name: "  Lap\u0000top  ", offlineReason: "kicked", sessions: [{ conversationId: "bad id", conversationTitle: "", adapter: "x", lastClaimAt: null }, A.sessions[0]] },
        { ...C, name: "n".repeat(200) },
      ],
      nextCursor: "bad\u0000cursor",
    });
    expect(got.items.map((d) => d.deviceId)).toEqual(["dev_b", "dev_c"]);
    expect(got.items[0]!.name).toBe("Laptop");
    expect(got.items[0]).not.toHaveProperty("offlineReason");
    expect(got.items[0]!.sessions).toEqual([A.sessions[0]]);
    expect(got.items[1]!.name.length).toBe(64);
    expect(got).not.toHaveProperty("nextCursor");
    expect(externalDevicesPageOf(null)).toEqual({ items: [] });
    expect(externalDevicesPageOf({ items: [], nextCursor: "x".repeat(513) })).not.toHaveProperty("nextCursor");
    expect(externalDevicesPageOf({ items: [], nextCursor: "" })).not.toHaveProperty("nextCursor");
    expect(externalDevicesPageOf({ items: [], nextCursor: "has space" }).nextCursor).toBe("has space");
  });
  // #1745: the server's "All conversations" session has conversationId "" (ALL_CONVERSATIONS); only that empty value is let through.
  it("keeps the All conversations session (conversationId \"\") and still drops other bad ids", () => {
    const all = { conversationId: "", conversationTitle: "All conversations", adapter: "codex", lastClaimAt: null };
    // Each bad id gets its own title, so a kept one can't pass for the real "" session (#7817: a " " special case must fail here).
    const bad = [" ", "  ", "\t", null, undefined].map((conversationId, i) => ({ ...all, conversationId, conversationTitle: `bad ${i}` }));
    const got = externalDevicesPageOf({ items: [{ ...B, sessions: [all, ...bad, A.sessions[0]] }] });
    expect(got.items[0]!.sessions).toEqual([all, A.sessions[0]]);
    expect(got.items[0]!.sessions.map((s) => s.conversationTitle)).toEqual(["All conversations", A.sessions[0]!.conversationTitle]);
  });
});

describe("Settings → External connections", () => {
  it("is a Settings section full owners see", () => {
    expect(SETTINGS_SECTIONS).toContain("external");
    expect(listedSections({})).toContain("external");
    expect(listedSections({ member: true })).not.toContain("external");
    expect(listedSections({ scoped: true })).not.toContain("external");
  });

  it("shows one row per device with name, agent, version, badge, state with reason, last seen; no action buttons", async () => {
    render(<ExternalDevicesSection api={fakeApi({ "": { items: [A, B, C] } })} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-list");
    expect(screen.getAllByTestId("external-device").map((r) => r.dataset.id)).toEqual(["dev_a", "dev_b", "dev_c"]);
    const a = within(row("dev_a"));
    expect(a.getByTestId("external-device-name").textContent).toBe("Build box");
    expect(a.getByTestId("external-device-update").textContent).toBe("Update available");
    expect(a.getByTestId("external-device-agent").textContent).toBe("Agent: Codex helper");
    expect(a.getByTestId("external-device-version").textContent).toBe("Client 1.4.0");
    expect(a.getByTestId("external-device-state").textContent).toBe("Online");
    expect(a.getByTestId("external-device-seen").textContent).toMatch(/^Last seen /);
    const b = within(row("dev_b"));
    expect(b.queryByTestId("external-device-update")).toBeNull();
    expect(b.getByTestId("external-device-state").textContent).toBe("Offline: token revoked");
    expect(b.getByTestId("external-device-seen").textContent).toMatch(/3 h ago/);
    const c = within(row("dev_c"));
    expect(c.getByTestId("external-device-name").textContent).toBe("Unnamed device");
    expect(c.getByTestId("external-device-version").textContent).toBe("Unregistered client");
    expect(c.queryByTestId("external-device-update")).toBeNull();
    expect(c.getByTestId("external-device-state").textContent).toBe("Offline");
    // The only buttons are the session toggles: nothing here acts on a device.
    expect(screen.getAllByRole("button").every((el) => el.dataset.testid === "external-device-toggle")).toBe(true);
  });

  it.each(["client_exit", "upgrading", "upgrade_required", "token_revoked", "timeout"] as const)("names the offline reason %s", async (reason) => {
    render(<ExternalDevicesSection api={fakeApi({ "": { items: [dev({ deviceId: "dev_r", state: "offline", offlineReason: reason })] } })} onSignedOut={() => undefined} />);
    const s = await screen.findByTestId("external-device-state");
    expect(s.textContent).toBe(`Offline: ${(en as Record<string, unknown>)[`external.reason.${reason}`]}`);
  });

  it("each row opens to its sessions", async () => {
    render(<ExternalDevicesSection api={fakeApi({ "": { items: [A, B] } })} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-list");
    const t = within(row("dev_a")).getByTestId("external-device-toggle");
    expect(t.getAttribute("aria-expanded")).toBe("false");
    expect(t.textContent).toBe("2 sessions");
    fireEvent.click(t);
    expect(t.getAttribute("aria-expanded")).toBe("true");
    const list = within(row("dev_a")).getByTestId("external-device-sessions");
    expect(list.id || list.parentElement!.id).toBe(t.getAttribute("aria-controls"));
    const titles = within(list).getAllByTestId("external-session-title").map((e) => e.textContent);
    expect(titles).toEqual(["Release notes", "Untitled conversation"]);
    expect(list.textContent).toMatch(/Runs codex · last turn 2 h ago/);
    expect(list.textContent).toMatch(/Runs claude · no turn yet/);
    fireEvent.click(t);
    expect(within(row("dev_a")).queryByTestId("external-device-sessions")).toBeNull();
    fireEvent.click(within(row("dev_b")).getByTestId("external-device-toggle"));
    expect(within(row("dev_b")).getByTestId("external-device-sessions-none")).toBeTruthy();
  });

  it("shows the All conversations session by its label, not the title the server sent (#1745)", async () => {
    const all = { conversationId: "", conversationTitle: "Ignored", adapter: "codex", lastClaimAt: null };
    render(<ExternalDevicesSection api={fakeApi({ "": { items: [dev({ deviceId: "dev_all", sessions: [all, A.sessions[0]!] })] } })} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-list");
    const t = within(row("dev_all")).getByTestId("external-device-toggle");
    expect(t.textContent).toBe("2 sessions");
    fireEvent.click(t);
    const titles = within(row("dev_all")).getAllByTestId("external-session-title").map((e) => e.textContent);
    expect(titles).toEqual(["All conversations", "Release notes"]);
    act(() => setLocale("zh-CN"));
    expect(within(row("dev_all")).getAllByTestId("external-session-title")[0]!.textContent).toBe("所有对话");
  });

  it("Show more asks with the cursor, appends without duplicates and focuses the first new row", async () => {
    const api = fakeApi({ "": { items: [A], nextCursor: "p2" }, p2: { items: [A, B], nextCursor: "p3" }, p3: { items: [C] } });
    render(<ExternalDevicesSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-list");
    fireEvent.click(screen.getByTestId("external-devices-more"));
    await waitFor(() => expect(screen.getAllByTestId("external-device").length).toBe(2));
    expect(api.externalDevices).toHaveBeenLastCalledWith("p2");
    await waitFor(() => expect(document.activeElement).toBe(within(row("dev_b")).getByTestId("external-device-toggle")));
    fireEvent.click(screen.getByTestId("external-devices-more"));
    await waitFor(() => expect(screen.getAllByTestId("external-device").map((r) => r.dataset.id)).toEqual(["dev_a", "dev_b", "dev_c"]));
    expect(api.externalDevices).toHaveBeenLastCalledWith("p3");
    expect(screen.queryByTestId("external-devices-more")).toBeNull();
  });

  it("a failed next page keeps the rows and says so", async () => {
    render(<ExternalDevicesSection api={fakeApi({ "": { items: [A], nextCursor: "p2" }, p2: new ApiError(500) })} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-list");
    fireEvent.click(screen.getByTestId("external-devices-more"));
    await screen.findByTestId("external-devices-more-error");
    expect(screen.getAllByTestId("external-device").length).toBe(1);
  });

  it("a 404 says this Orcie does not list devices yet", async () => {
    render(<ExternalDevicesSection api={fakeApi({ "": new ApiError(404) })} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-unserved");
    expect(screen.queryByTestId("external-devices-load-error")).toBeNull();
  });

  it("another error offers Try again, which loads again", async () => {
    const pages: Record<string, ExternalDevicesPage | Error> = { "": new ApiError(500) };
    const api = fakeApi(pages);
    render(<ExternalDevicesSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-load-error");
    pages[""] = { items: [] };
    fireEvent.click(screen.getByTestId("external-devices-retry"));
    await screen.findByTestId("external-devices-empty");
    expect(api.externalDevices).toHaveBeenCalledTimes(2);
  });

  it("signed out goes to sign-in", async () => {
    const out = vi.fn();
    render(<ExternalDevicesSection api={fakeApi({ "": new SignedOutError() })} onSignedOut={out} />);
    await waitFor(() => expect(out).toHaveBeenCalled());
  });

  it("speaks zh-CN, and no shown string says connector", async () => {
    act(() => setLocale("zh-CN"));
    render(<ExternalDevicesSection api={fakeApi({ "": { items: [B] } })} onSignedOut={() => undefined} />);
    await screen.findByTestId("external-devices-list");
    expect(screen.getByTestId("external-devices-title").textContent).toBe((zh as Record<string, unknown>)["external.heading"]);
    expect(screen.getByTestId("external-device-state").textContent).toContain((zh as Record<string, unknown>)["external.reason.token_revoked"] as string);
    const all = [en, zh].flatMap((m) => Object.entries(m).filter(([k]) => k.startsWith("external.") || k.startsWith("settings.section.external")).map(([, v]) => JSON.stringify(v)));
    expect(all.length).toBeGreaterThan(40);
    expect(all.some((v) => /connector|连接器/i.test(v))).toBe(false);
  });
});
