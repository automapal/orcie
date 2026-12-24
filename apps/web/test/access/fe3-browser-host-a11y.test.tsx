// @vitest-environment jsdom
// #298 Next 1 [automapal-orcie-fe-3]: Settings → Browser and Host agents, by keyboard. The cap field stays focusable while it
// saves (read-only, not disabled) and focus is back on it after; an out-of-range number marks the field invalid and names the
// error as its description. Each risk confirm (host agents, relaxed mode, relaxed per chat, a person as manager) has its alert
// on the words only, not around its buttons (Escape on the Safety confirms is fe-2's #986, tested there).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsSection } from "../../src/BrowserSettingsSection";
import { HostAgentsSection } from "../../src/HostAgentsSection";
import { Api, ApiError, managerConfirmOf } from "../../src/api";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { RelaxedChatBar } from "../../src/RelaxedChat";
import { SafetySection } from "../../src/SafetySection";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

type Cap = { maxMb: number; limitMb: number };
const cap = (set: (n: number) => Promise<number> = async (n) => n) => ({
  browserDownloadCap: vi.fn(async (): Promise<Cap> => ({ maxMb: 100, limitMb: 10240 })), setBrowserDownloadCap: vi.fn(set),
});

describe("Settings → Browser", () => {
  it("Enter in the field saves; the field stays focusable while saving and keeps focus after", async () => {
    let done!: (n: number) => void;
    render(<BrowserSettingsSection api={cap(() => new Promise((r) => { done = r; }))} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    input.focus();
    fireEvent.change(input, { target: { value: "2048" } });
    fireEvent.submit(input.closest("form")!);
    expect(input).not.toBeDisabled();
    expect(input).toHaveAttribute("readonly");
    await act(async () => { done(2048); });
    expect(await screen.findByTestId("browser-cap-note")).toHaveAttribute("role", "status");
    expect(input).not.toHaveAttribute("readonly");
    expect(input).toHaveFocus();
  });
  it("Save by keyboard: focus goes to the field once Save turns disabled", async () => {
    render(<BrowserSettingsSection api={cap()} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    fireEvent.change(input, { target: { value: "300" } });
    const save = screen.getByTestId("browser-cap-save");
    save.focus(); fireEvent.click(save);
    await screen.findByTestId("browser-cap-note");
    expect(save).toBeDisabled();
    await waitFor(() => expect(input).toHaveFocus());
  });
  it("out of range: the field is invalid, described by the error, and focused; typing clears it", async () => {
    const api = cap();
    render(<BrowserSettingsSection api={api} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    fireEvent.change(input, { target: { value: "99999" } });
    const save = screen.getByTestId("browser-cap-save");
    save.focus(); fireEvent.click(save);
    const note = await screen.findByTestId("browser-cap-note");
    expect(note).toHaveAttribute("role", "alert");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(new RegExp(`${screen.getByTestId("browser-cap-hint").textContent} ${note.textContent}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    expect(input.getAttribute("aria-describedby")).toContain("browser-cap-note");
    expect(input).toHaveFocus();
    expect(api.setBrowserDownloadCap).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "50" } });
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input.getAttribute("aria-describedby")).toBe("browser-cap-hint");
  });
  it("the server's bad_cap marks the field invalid too", async () => {
    render(<BrowserSettingsSection api={cap(async () => { throw new ApiError(400, "bad_cap"); })} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    fireEvent.change(input, { target: { value: "500" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
    expect(input.getAttribute("aria-describedby")).toContain("browser-cap-note");
  });
  it("a failure that is not the number does not mark the field invalid", async () => {
    render(<BrowserSettingsSection api={cap(async () => { throw new ApiError(500, "internal"); })} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    fireEvent.change(input, { target: { value: "500" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    expect(await screen.findByTestId("browser-cap-note")).toHaveAttribute("role", "alert");
    expect(input).not.toHaveAttribute("aria-invalid");
  });
});

describe("Settings → Host agents confirm", () => {
  const host = (setHostAgents = vi.fn(async () => ({ on: true, since: "2026-12-13T20:00:00Z" }))) =>
    ({ hostAgents: vi.fn(async () => ({ on: false })), setHostAgents });
  it("the alert is the warning, not its buttons", async () => {
    render(<HostAgentsSection api={host()} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("host-agents-switch"));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("runs as you");
    expect(alert).not.toContainElement(screen.getByTestId("host-agents-confirm-yes"));
    expect(alert).not.toContainElement(screen.getByTestId("host-agents-confirm-no"));
  });
  it("Chinese: the warning is still the alert", async () => {
    act(() => setLocale("zh-CN"));
    render(<HostAgentsSection api={host()} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("host-agents-switch"));
    expect(screen.getByRole("alert")).toBe(screen.getByTestId("host-agents-confirm-text"));
  });
});

describe("the other risk confirms: the alert is the words, not the buttons", () => {
  const wordsOnly = (alert: HTMLElement, ...buttons: string[]) => {
    expect(within(alert).queryAllByRole("button")).toHaveLength(0);
    for (const b of buttons) expect(screen.getByTestId(b)).toBeVisible();
    expect(screen.getAllByRole("alert")).toEqual([alert]);
  };
  it("Settings → Safety: relaxed mode", async () => {
    const api = { safety: vi.fn(async () => ({ relaxed: false })), setSafety: vi.fn(async (on: boolean) => ({ relaxed: on })), hostAgents: vi.fn(async () => undefined) } as unknown as Api;
    render(<SafetySection api={api} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("safety-relaxed"));
    const alert = screen.getByRole("alert");
    expect(alert).toBe(screen.getByTestId("safety-confirm-text"));
    expect(alert).toContainElement(screen.getByTestId("safety-confirm-shared"));
    wordsOnly(alert, "safety-confirm-yes", "safety-confirm-no");
  });
  it("relaxed per chat", () => {
    render(<RelaxedChatBar relaxed={{ mode: "off", effective: false }} canChange onSet={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("chat-relaxed-change"));
    fireEvent.click(screen.getByTestId("chat-relaxed-default"));
    fireEvent.click(screen.getByTestId("chat-relaxed-save"));
    const alert = screen.getByRole("alert");
    expect(alert).toBe(screen.getByTestId("chat-relaxed-confirm-text"));
    expect(alert).toContainElement(screen.getByTestId("chat-relaxed-confirm-why"));
    wordsOnly(alert, "chat-relaxed-confirm-yes", "chat-relaxed-confirm-no");
  });
  it("a person as manager (org chart), in Chinese too", async () => {
    for (const locale of ["en", "zh-CN"] as const) {
      act(() => setLocale(locale));
      const ag = (id: string): OrgChartAgent => ({ id, name: id.toUpperCase(), status: "idle", dmId: `dm-${id}`, role: "worker", org: { manager: "", team: "" } });
      const err = new ApiError(409, "manager_confirm", undefined, undefined, undefined, { confirm: managerConfirmOf({ agents: [{ id: "dev", name: "DEV" }], gains: [{ personId: "p_pat", agents: ["dev"] }] }) });
      const { unmount } = render(<OrgChart agents={[ag("dev")]} people={[{ id: "p_pat", name: "Pat" }]} onOpen={vi.fn()} onSave={vi.fn(async () => { throw err; })} />);
      fireEvent.click(screen.getAllByTestId("org-edit")[0]!);
      fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p_pat" } });
      fireEvent.click(screen.getByTestId("org-save"));
      const alert = await screen.findByTestId("org-confirm-text");
      expect(alert).toHaveAttribute("role", "alert");
      expect(alert).toContainElement(screen.getByTestId("org-confirm-agents"));
      expect(within(alert).queryAllByRole("button")).toHaveLength(0);
      expect(screen.getByTestId("org-confirm")).not.toHaveAttribute("role");
      unmount();
    }
  });
});
