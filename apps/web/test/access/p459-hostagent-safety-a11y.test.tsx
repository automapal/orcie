// #459 [automapal-orcie-fe-4] HostAgent, HostAgentsSection and SafetySection a11y, in English and 简体中文. The host agents
// switch is named by its label alone (not "label + On/Off"), described by its state, the first-owner line, the default line and
// the note, and a save is said in a status that is there from the start. On the host agent bar Restart is described by the
// crashed line and Unlink by the session it unlinks (before the hint and a refusal). The relaxed-mode switch is described by
// the shared-rooms line too.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { HostAgentView } from "../../src/contract";
import { HostAgentBar } from "../../src/HostAgent";
import { HostAgentsSection } from "../../src/HostAgentsSection";
import { setLocale, t } from "../../src/i18n";
import { SafetySection } from "../../src/SafetySection";

const noop = () => undefined;
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
function gate<T>() {
  let open!: (v: T) => void, fail!: (e: unknown) => void;
  const p = new Promise<T>((y, n) => { open = y; fail = n; });
  return { p, open, fail };
}

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#459 host agents and safety a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("host switch: named by its label alone, described by its state, first-owner line and default line", async () => {
    render(<HostAgentsSection api={{ hostAgents: async () => ({ on: false }), setHostAgents: vi.fn() } as never} onSignedOut={noop} readOnly />);
    const sw = await screen.findByTestId("host-agents-switch");
    expect(sw).toHaveAccessibleName(t("settings.host.label"));
    expect(ids(sw)).toEqual([screen.getByTestId("host-agents-state").id, screen.getByTestId("host-agents-first-owner").id, screen.getByTestId("host-agents-sub").id]);
    expect(sw).toHaveAccessibleDescription(`${t("settings.safety.state.off")} ${t("settings.host.firstOwner")} ${t("settings.host.sub")}`);
  });

  it("host switch: a save is said in a status there from the start, which clears; the note describes the switch after", async () => {
    const save = gate<{ on: boolean }>();
    const api = { hostAgents: async () => ({ on: true }), setHostAgents: vi.fn(() => save.p) };
    render(<HostAgentsSection api={api as never} onSignedOut={noop} />);
    const sw = await screen.findByTestId("host-agents-switch");
    const said = screen.getByTestId("host-agents-said");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent(/^$/);
    await act(async () => { fireEvent.click(sw); });
    expect(said).toHaveTextContent(t("settings.host.turningOff"));
    await act(async () => { save.open({ on: false }); });
    expect(screen.getByTestId("host-agents-said")).toHaveTextContent(/^$/);
    const note = screen.getByTestId("host-agents-note");
    expect(ids(sw).at(-1)).toBe(note.id);
    expect(sw).toHaveAccessibleName(t("settings.host.label"));
  });

  it("host switch: Turn on in the confirm says Turning on…, and a refusal clears it", async () => {
    const save = gate<{ on: boolean }>();
    render(<HostAgentsSection api={{ hostAgents: async () => ({ on: false }), setHostAgents: vi.fn(() => save.p) } as never} onSignedOut={noop} />);
    fireEvent.click(await screen.findByTestId("host-agents-switch"));
    await act(async () => { fireEvent.click(screen.getByTestId("host-agents-confirm-yes")); });
    expect(screen.getByTestId("host-agents-said")).toHaveTextContent(t("settings.host.turningOn"));
    await act(async () => { save.fail(new ApiError(403, "first_owner_only")); });
    expect(screen.getByTestId("host-agents-said")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("host-agents-note")).toHaveTextContent(t("settings.host.firstOwner"));
  });

  it("host bar: Restart is described by the crashed line, Unlink by its session, then the hint and a refusal", async () => {
    const onUnlink = vi.fn(async () => { throw new ApiError(409, "not_linked"); });
    render(<HostAgentBar host={{ folder: "/srv/site", state: "crashed", tmuxSession: "work" } as HostAgentView} onRestart={vi.fn(async () => undefined)} onUnlink={onUnlink} onSignedOut={noop} />);
    const restart = screen.getByTestId("host-agent-restart");
    expect(restart).toHaveAccessibleDescription(t("host.crashed"));
    const unlink = screen.getByTestId("host-agent-unlink");
    expect(ids(unlink)[0]).toBe(screen.getByTestId("host-agent-session").id);
    expect(unlink).toHaveAccessibleDescription(`${t("host.linked", { session: "work" })} ${t("host.unlinkHint")}`);
    await act(async () => { fireEvent.click(unlink); });
    const err = await screen.findByTestId("host-agent-error");
    expect(ids(unlink)).toEqual([screen.getByTestId("host-agent-session").id, ids(unlink)[1], err.id]);
    expect(restart).toHaveAccessibleDescription(t("host.crashed"));
  });

  it("two host bars don't share the ids their buttons are described by", () => {
    const host = { folder: "/srv/site", state: "crashed", tmuxSession: "work" } as HostAgentView;
    render(<><HostAgentBar host={host} onRestart={vi.fn()} onUnlink={vi.fn()} onSignedOut={noop} /><HostAgentBar host={host} onRestart={vi.fn()} onUnlink={vi.fn()} onSignedOut={noop} /></>);
    const [a, b] = screen.getAllByTestId("host-agent-restart");
    expect(ids(a!)).toHaveLength(1);
    expect(ids(a!)).not.toEqual(ids(b!));
  });

  it("relaxed mode: the switch is described by the shared-rooms line too, after the default line", async () => {
    const api = { safety: vi.fn(async () => ({ relaxed: false })), setSafety: vi.fn(), hostAgents: vi.fn(async () => undefined) } as unknown as Api;
    render(<SafetySection api={api} onSignedOut={noop} />);
    const sw = await screen.findByTestId("safety-relaxed");
    expect(sw).toHaveAccessibleName(t("settings.safety.label"));
    expect(ids(sw).at(-1)).toBe(screen.getByTestId("safety-shared").id);
    expect(sw).toHaveAccessibleDescription(`${t("settings.safety.state.off")} ${t("settings.safety.default")} ${t("settings.safety.shared")}`);
  });
});
