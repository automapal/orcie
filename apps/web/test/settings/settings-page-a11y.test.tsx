// Settings page a11y [automapal-orcie-frontend]: a busy Save or Clear stays focusable (aria-disabled, #858) and one press sends one
// request; Escape in a confirm closes only that confirm (not one a control already handled, nor whatever holds the page) and
// gives focus back to its opener; a failed save is announced as an alert (en + zh-CN).
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, ApiError } from "../../src/api";
import { SharedNameSection } from "../../src/SharedNameSection";
import { BrowserSettingsSection } from "../../src/BrowserSettingsSection";
import { SafetySection } from "../../src/SafetySection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open: () => open() }; };
afterEach(() => { act(() => setLocale("en")); });

/** A document-level Escape listener, standing in for whatever holds the page (a menu, a dialog). */
function outerEscape() {
  const seen = vi.fn();
  const on = (e: KeyboardEvent) => { if (e.key === "Escape") seen(); };
  document.addEventListener("keydown", on);
  return { seen, off: () => document.removeEventListener("keydown", on) };
}

describe.each(["en", "zh-CN"] as const)("Settings page a11y (%s)", (locale) => {
  it("shared name: Save and Clear stay focusable while saving, and a second press sends nothing", async () => {
    act(() => setLocale(locale));
    const g = gate();
    const setSharedName = vi.fn(async (n: string) => { await g.p; return n; });
    const api = { sharedName: vi.fn(async () => "Ann"), setSharedName } as unknown as Api;
    render(<SharedNameSection api={api} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("shared-name-input");
    fireEvent.change(input, { target: { value: "Ann B" } });
    const save = screen.getByTestId("shared-name-save");
    act(() => save.focus());
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.submit(screen.getByTestId("shared-name"));
    expect(setSharedName).toHaveBeenCalledTimes(1);
    expect(save).not.toBeDisabled();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("shared-name-clear")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("shared-name-clear")).not.toBeDisabled();
    expect(input).toHaveAttribute("readonly");
    expect(document.activeElement).toBe(save);
    fireEvent.click(screen.getByTestId("shared-name-clear"));
    expect(setSharedName).toHaveBeenCalledTimes(1);
    await act(async () => { g.open(); await g.p; });
    await screen.findByTestId("shared-name-note");
    // Save is now disabled (nothing changed): focus goes to the field, not the page.
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("shared name: a refused save is announced as an alert", async () => {
    act(() => setLocale(locale));
    const api = { sharedName: vi.fn(async () => ""), setSharedName: vi.fn(async () => { throw new ApiError(400, "bad_name"); }) } as unknown as Api;
    render(<SharedNameSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("shared-name-input"), { target: { value: "x@y.z" } });
    fireEvent.click(screen.getByTestId("shared-name-save"));
    expect(await screen.findByTestId("shared-name-note")).toHaveAttribute("role", "alert");
  });

  it("browser cap: Save stays focusable while saving, and a second press sends nothing", async () => {
    act(() => setLocale(locale));
    const g = gate();
    const setBrowserDownloadCap = vi.fn(async (n: number) => { await g.p; return n; });
    const api = { browserDownloadCap: vi.fn(async () => ({ maxMb: 100, limitMb: 1000 })), setBrowserDownloadCap };
    render(<BrowserSettingsSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("browser-cap"), { target: { value: "200" } });
    const save = screen.getByTestId("browser-cap-save");
    act(() => save.focus());
    fireEvent.click(save);
    fireEvent.click(save);
    expect(setBrowserDownloadCap).toHaveBeenCalledTimes(1);
    expect(save).not.toBeDisabled();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(save);
    await act(async () => { g.open(); await g.p; });
    expect(await screen.findByTestId("browser-cap-note")).toHaveAttribute("role", "status");
  });

  it("browser cap: a failed save is announced as an alert", async () => {
    act(() => setLocale(locale));
    const api = { browserDownloadCap: vi.fn(async () => ({ maxMb: 100, limitMb: 1000 })), setBrowserDownloadCap: vi.fn(async () => { throw new Error("offline"); }) };
    render(<BrowserSettingsSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("browser-cap"), { target: { value: "200" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    expect(await screen.findByTestId("browser-cap-note")).toHaveAttribute("role", "alert");
  });

  it("safety: Escape closes only the confirm and gives focus back to the switch", async () => {
    act(() => setLocale(locale));
    const api = { safety: vi.fn(async () => ({ relaxed: false })), setSafety: vi.fn() } as unknown as Api;
    render(<SafetySection api={api} onSignedOut={() => undefined} />);
    const sw = await screen.findByTestId("safety-relaxed");
    act(() => sw.focus());
    fireEvent.click(sw);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("safety-confirm-no")));
    const outer = outerEscape();
    try {
      // An Escape a control inside already handled (default prevented) leaves the confirm open.
      const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      handled.preventDefault();
      act(() => { screen.getByTestId("safety-confirm-no").dispatchEvent(handled); });
      expect(screen.getByTestId("safety-confirm")).toBeInTheDocument();
      outer.seen.mockClear();
      fireEvent.keyDown(screen.getByTestId("safety-confirm-no"), { key: "Escape" });
      expect(screen.queryByTestId("safety-confirm")).toBeNull();
      expect(outer.seen).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(sw);
      expect(api.setSafety).not.toHaveBeenCalled();
    } finally { outer.off(); }
  });

  it("connectors: Escape in the Remove confirm closes only it and gives focus back to Remove", async () => {
    act(() => setLocale(locale));
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const api = new Api({ fetch: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      if (u === "/api/agents") return json({ agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] });
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [{ name: "linear", host: "linear.example.com", headers: {}, tools: [{ name: "a", description: "a" }] }] });
      if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] });
      return new Response(JSON.stringify({ error: "missing" }), { status: 404 });
    }) as unknown as typeof fetch });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const remove = await screen.findByTestId("connectors-settings-remove");
    act(() => remove.focus());
    fireEvent.click(remove);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-confirm-no")));
    const outer = outerEscape();
    try {
      const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      handled.preventDefault();
      act(() => { screen.getByTestId("connectors-settings-confirm-no").dispatchEvent(handled); });
      expect(screen.getByTestId("connectors-settings-confirm")).toBeInTheDocument();
      outer.seen.mockClear();
      fireEvent.keyDown(screen.getByTestId("connectors-settings-confirm-no"), { key: "Escape" });
      expect(screen.queryByTestId("connectors-settings-confirm")).toBeNull();
      expect(outer.seen).not.toHaveBeenCalled();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-remove")));
    } finally { outer.off(); }
  });
});
