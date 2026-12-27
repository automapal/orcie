// #443 a11y pass [automapal-orcie-fe-4]: host agents switch, host agent bar and Pause and daily limits, in en and zh-CN.
// The host switch is described by its note and (read-only) the first-owner line; a refusal in the confirm describes Turn on.
// A failed Restart or Unlink describes its own button; Unlink's hint is its description, not only a hover title. The limits
// dialog has ids of its own, a status for its reading line and a saved status that is there from the start, a refusal that
// describes the button used, Escape that closes it only when idle, and a ref so a double Enter sends once.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostAgentBar } from "../../src/HostAgent";
import { HostAgentsSection } from "../../src/HostAgentsSection";
import { LimitsDialog } from "../../src/LimitsDialog";
import { ApiError, normalizeLimits } from "../../src/api";
import type { HostAgentView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); act(() => setLocale("en")); localStorage.clear(); });

const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id));
const view = (over: Record<string, unknown> = {}) => normalizeLimits({ agentId: "ada", autonomy: "supervised", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 1234, usedActions: 7, resetsAt: "2026-12-05T00:00:00.000Z", ...over })!;
function later<T>() {
  let ok!: (v: T) => void;
  const p = new Promise<T>((a) => { ok = a; });
  return { p, ok };
}

describe.each(["en", "zh-CN"] as const)("#443 host agents and limits a11y (%s)", (locale) => {
  it("host switch: a refused Turn on describes Turn on and the switch; read-only, the first-owner line describes the switch", async () => {
    act(() => setLocale(locale));
    const setHostAgents = vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); });
    const { unmount } = render(<HostAgentsSection api={{ hostAgents: async () => ({ on: false }), setHostAgents } as never} onSignedOut={() => undefined} />);
    const sw = await screen.findByTestId("host-agents-switch");
    // #459 [automapal-orcie-fe-4]: the switch is described by its state and default line first; the note and first-owner line follow.
    expect(describedBy(sw)).not.toContain(screen.queryByTestId("host-agents-note"));
    fireEvent.click(sw);
    const yes = screen.getByTestId("host-agents-confirm-yes");
    act(() => yes.focus());
    await act(async () => { fireEvent.click(yes); });
    const note = await screen.findByTestId("host-agents-note");
    expect(note).toHaveTextContent(t("settings.host.needs2fa"));
    expect(describedBy(yes)).toEqual([screen.getByTestId("host-agents-confirm-text"), note]);
    expect(describedBy(sw).at(-1)).toBe(note);
    expect(yes).toHaveFocus();
    unmount();
    render(<HostAgentsSection api={{ hostAgents: async () => ({ on: false }), setHostAgents } as never} onSignedOut={() => undefined} readOnly />);
    expect(describedBy(await screen.findByTestId("host-agents-switch"))).toContain(screen.getByTestId("host-agents-first-owner"));
  });

  it("host switch: what turning it off did describes the switch", async () => {
    act(() => setLocale(locale));
    render(<HostAgentsSection api={{ hostAgents: async () => ({ on: true }), setHostAgents: async () => ({ on: false }) } as never} onSignedOut={() => undefined} />);
    const sw = await screen.findByTestId("host-agents-switch");
    await act(async () => { fireEvent.click(sw); });
    const note = await screen.findByTestId("host-agents-note");
    expect(note).toHaveAttribute("role", "status");
    expect(describedBy(sw).at(-1)).toBe(note);
  });

  it("host bar: Unlink is described by its hint; a failure describes only the button that failed", async () => {
    act(() => setLocale(locale));
    const onRestart = vi.fn(async () => { throw new ApiError(500, "x"); });
    const onUnlink = vi.fn(async () => { throw new ApiError(409, "not_linked"); });
    render(<HostAgentBar host={{ folder: "/srv/site", state: "crashed", tmuxSession: "work" } as HostAgentView} onRestart={onRestart} onUnlink={onUnlink} onSignedOut={() => undefined} />);
    const restart = screen.getByTestId("host-agent-restart");
    const unlink = screen.getByTestId("host-agent-unlink");
    // #459 [automapal-orcie-fe-4]: the session line comes first, then the hint; Restart is described by the crashed line.
    const session = t("host.linked", { session: "work" });
    expect(unlink).toHaveAccessibleDescription(`${session} ${t("host.unlinkHint")}`);
    await act(async () => { fireEvent.click(restart); });
    const err = await screen.findByTestId("host-agent-error");
    expect(err).toHaveTextContent(t("host.err.restart"));
    expect(describedBy(restart)).toEqual([screen.getByTestId("host-agent-crashed"), err]);
    expect(unlink).toHaveAccessibleDescription(`${session} ${t("host.unlinkHint")}`);
    await act(async () => { fireEvent.click(unlink); });
    const err2 = await screen.findByTestId("host-agent-error");
    expect(err2).toHaveTextContent(t("host.err.not_linked"));
    expect(describedBy(restart)).toEqual([screen.getByTestId("host-agent-crashed")]);
    expect(describedBy(unlink).map((e) => e?.textContent)).toEqual([session, t("host.unlinkHint"), t("host.err.not_linked")]);
  });

  it("limits: the reading line is a status, the dialog's ids are its own, and the saved status is there from the start", async () => {
    act(() => setLocale(locale));
    const load = later<ReturnType<typeof view>>();
    const props = { name: "Ada", onSave: async () => view({ dailyActions: 500 }), onPause: async () => view(), onClose: () => undefined };
    render(<><LimitsDialog {...props} load={() => load.p} /><LimitsDialog {...props} load={async () => view()} /></>);
    expect(screen.getAllByTestId("limits-reading")[0]).toHaveAttribute("role", "status");
    const [a, b] = screen.getAllByRole("dialog");
    expect(a!.getAttribute("aria-labelledby")).not.toBe(b!.getAttribute("aria-labelledby"));
    await act(async () => { load.ok(view()); });
    const live = screen.getAllByTestId("limits-live");
    expect(live).toHaveLength(2);
    for (const l of live) { expect(l).toHaveAttribute("role", "status"); expect(l).toBeEmptyDOMElement(); }
    for (const f of screen.getAllByTestId("limits-actions")) fireEvent.change(f, { target: { value: "x" } });
    const [i1, i2] = screen.getAllByTestId("limits-actions");
    expect(i1!.getAttribute("aria-describedby")).not.toBe(i2!.getAttribute("aria-describedby"));
    // #455: the field's range describes it too; the invalid line comes first.
    expect(describedBy(i1!)[0]).toBe(screen.getAllByTestId("limits-invalid")[0]);
  });

  it("limits: a refused Pause describes Pause, a refused Save describes Save; a double Enter sends once", async () => {
    act(() => setLocale(locale));
    const save = later<ReturnType<typeof view>>();
    const onSave = vi.fn().mockRejectedValueOnce(new ApiError(400, "bad_limits")).mockImplementation(() => save.p);
    const onPause = vi.fn(async () => { throw new ApiError(500, "x"); });
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={onSave} onPause={onPause} onClose={() => undefined} />);
    const pause = await screen.findByTestId("limits-pause");
    await waitFor(() => expect(pause).toHaveFocus());
    await act(async () => { fireEvent.click(pause); });
    const err = await screen.findByTestId("limits-error");
    expect(describedBy(pause)).toEqual([err]);
    expect(screen.getByTestId("limits-save")).not.toHaveAttribute("aria-describedby");
    fireEvent.change(screen.getByTestId("limits-actions"), { target: { value: "500" } });
    const saveBtn = screen.getByTestId("limits-save");
    act(() => saveBtn.focus());
    await act(async () => { fireEvent.click(saveBtn); });
    const err2 = await screen.findByTestId("limits-error");
    expect(err2).toHaveTextContent(t("limits.err.bad"));
    expect(describedBy(screen.getByTestId("limits-save"))).toEqual([err2]);
    expect(pause).not.toHaveAttribute("aria-describedby");
    const field = screen.getByTestId("limits-actions");
    act(() => { fireEvent.submit(field); fireEvent.submit(field); });
    expect(onSave).toHaveBeenCalledTimes(2);
    await act(async () => { save.ok(view({ dailyActions: 500 })); });
    expect(await screen.findByTestId("limits-saved")).toHaveTextContent(t("limits.saved"));
    expect(screen.getByTestId("limits-live")).toContainElement(screen.getByTestId("limits-saved"));
  });

  it("limits: Escape does nothing while it saves, then closes it", async () => {
    act(() => setLocale(locale));
    const pause = later<ReturnType<typeof view>>();
    const onClose = vi.fn();
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={() => pause.p} onClose={onClose} />);
    const btn = await screen.findByTestId("limits-pause");
    await act(async () => { fireEvent.click(btn); });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { pause.ok(view({ paused: true })); });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
