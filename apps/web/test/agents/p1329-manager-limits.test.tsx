// #1329 [automapal-orcie-fe-2]: D125 limits on the page, in en and zh-CN. A member who manages an agent reads its daily limits,
// usage and autonomy and may only lower them: a raise (typed, or a blank box whose default is higher) is not sent, a higher
// autonomy level is not offered, the server's 403 only_lower is said in the page's words, and 403 cannot_send turns it read-only.
// No pause or resume (the owner's, #1320).
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { AgentLimitsView } from "../../src/contract";
import { ManagedAgentProfile } from "../../src/ManagedAgentProfile";
import { ManagedAgentLimits, lowerOnly, managedLimitsErrorText } from "../../src/ManagedAgentLimits";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const view = (over: Partial<AgentLimitsView> = {}): AgentLimitsView => ({
  agentId: "a1", autonomy: "supervised", paused: false, dailyTokens: 200_000, dailyActions: 100,
  effectiveDailyTokens: 200_000, effectiveDailyActions: 100, usedTokens: 1_000, usedActions: 3, resetsAt: "2026-12-27T00:00:00Z", ...over,
});
const fakeApi = (over: Record<string, unknown> = {}) => ({
  agentLimits: vi.fn(async () => view()),
  setAgentLimits: vi.fn(async (_id: string, c: Partial<AgentLimitsView>) => view(c)),
  setAutonomy: vi.fn(async () => ({ ok: true })),
  profileHistory: vi.fn(async () => []), proposals: vi.fn(async () => []), runbooks: vi.fn(async () => []),
  ...over,
}) as unknown as Api;
const mount = (api: Api, readOnly = false) => render(<ManagedAgentLimits api={api} agentId="a1" name="Dev" readOnly={readOnly} onSignedOut={() => undefined} />);

describe("#1329 lowerOnly", () => {
  it("allows the same or lower, refuses a raise and a blank box above the current limit", () => {
    expect(lowerOnly("100", 100, "actions")).toBe("ok");
    expect(lowerOnly("50", 100, "actions")).toBe("ok");
    expect(lowerOnly("101", 100, "actions")).toBe("raise");
    expect(lowerOnly("", 100, "actions")).toBe("raise");
    expect(lowerOnly("", 1_000, "actions")).toBe("ok");
    expect(lowerOnly("abc", 100, "actions")).toBe("bad");
  });
});

describe.each(["en", "zh-CN"] as const)("#1329 a manager's limits and autonomy (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("a lower limit saves only the changed field and says so", async () => {
    setup();
    const api = fakeApi();
    mount(api);
    const save = await screen.findByTestId("managed-limits-save");
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId("managed-limits-actions"), { target: { value: "40" } });
    expect(screen.queryByTestId("managed-limits-why")).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(api.setAgentLimits).toHaveBeenCalledWith("a1", { dailyActions: 40 }));
    const note = await screen.findByTestId("managed-limits-note");
    expect(note.textContent).toBe(t("limits.saved"));
    await waitFor(() => expect(note).toHaveFocus());
  });

  it("a raise, typed or by a blank box, is explained and not sent", async () => {
    setup();
    const api = fakeApi();
    mount(api);
    const save = await screen.findByTestId("managed-limits-save");
    fireEvent.change(screen.getByTestId("managed-limits-tokens"), { target: { value: "300000" } });
    expect(screen.getByTestId("managed-limits-why").textContent).toBe(t("managed.limits.why.raise"));
    expect(screen.getByTestId("managed-limits-tokens")).toHaveAttribute("aria-invalid", "true");
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId("managed-limits-tokens"), { target: { value: "" } });
    expect(screen.getByTestId("managed-limits-why").textContent).toBe(t("managed.limits.why.raise"));
    expect(save).toBeDisabled();
    fireEvent.submit(screen.getByTestId("managed-limits-form"));
    expect(api.setAgentLimits).not.toHaveBeenCalled();
  });

  it("the server's 403 only_lower is said in the page's words and the saved values are read again", async () => {
    setup();
    let reads = 0;
    const api = fakeApi({
      setAgentLimits: vi.fn(async () => { throw new ApiError(403, "only_lower"); }),
      // The owner lowered it meanwhile: the second read holds 5.
      agentLimits: vi.fn(async () => (reads++ === 0 ? view() : view({ dailyActions: 5, effectiveDailyActions: 5 }))),
    });
    mount(api);
    fireEvent.change(await screen.findByTestId("managed-limits-actions"), { target: { value: "10" } });
    fireEvent.click(screen.getByTestId("managed-limits-save"));
    const err = await screen.findByTestId("managed-limits-error");
    expect(err.textContent).toBe(t("managed.limits.err.onlyLower"));
    await waitFor(() => expect(api.agentLimits).toHaveBeenCalledTimes(2));
    // The boxes show what is saved now, as the message says (not the refused 10).
    await waitFor(() => expect(screen.getByTestId("managed-limits-actions")).toHaveValue("5"));
    expect(screen.queryByTestId("managed-limits-why")).toBeNull();
    await waitFor(() => expect(err).toHaveFocus());
    expect(managedLimitsErrorText(new ApiError(403, "only_lower"), "autonomy")).toBe(t("managed.limits.err.onlyLower"));
  });

  it("autonomy offers only this level and lower ones; lowering calls setAutonomy", async () => {
    setup();
    const api = fakeApi();
    mount(api);
    const select = await screen.findByTestId("managed-autonomy-level");
    const values = [...select.querySelectorAll("option")].map((o) => o.value);
    expect(values).toEqual(["off", "supervised"]);
    expect(screen.getByTestId("managed-autonomy-save")).toBeDisabled();
    fireEvent.change(select, { target: { value: "off" } });
    fireEvent.click(screen.getByTestId("managed-autonomy-save"));
    await waitFor(() => expect(api.setAutonomy).toHaveBeenCalledWith("a1", "off"));
    expect((await screen.findByTestId("managed-limits-note")).textContent).toBe(t("managed.autonomy.saved", { level: t("agent.autonomy.off") }));
    await waitFor(() => expect([...screen.getByTestId("managed-autonomy-level").querySelectorAll("option")].map((o) => o.value)).toEqual(["off"]));
    expect(screen.getByText(t("managed.autonomy.lowest"))).toBeTruthy();
  });

  it("403 cannot_send turns it read-only, focused, with no Save left", async () => {
    setup();
    const api = fakeApi({ setAgentLimits: vi.fn(async () => { throw new ApiError(403, "cannot_send"); }) });
    mount(api);
    fireEvent.change(await screen.findByTestId("managed-limits-actions"), { target: { value: "10" } });
    fireEvent.click(screen.getByTestId("managed-limits-save"));
    const ro = await screen.findByTestId("managed-limits-readonly");
    expect(ro.textContent).toBe(t("managed.limits.readOnly", { name: "Dev" }));
    await waitFor(() => expect(ro).toHaveFocus());
    expect(screen.queryByTestId("managed-limits-save")).toBeNull();
    expect(screen.queryByTestId("managed-autonomy-save")).toBeNull();
    expect(screen.queryByTestId("managed-limits-error")).toBeNull();
  });

  it("read-only from the start: values shown, nothing offered, no pause or resume", async () => {
    setup();
    mount(fakeApi(), true);
    expect(await screen.findByTestId("managed-limits-tokens")).toHaveAttribute("readonly");
    expect(screen.getByTestId("managed-limits-readonly")).toBeTruthy();
    expect(screen.queryByTestId("managed-limits-save")).toBeNull();
    expect(screen.queryByTestId("managed-autonomy-save")).toBeNull();
    expect(screen.getByTestId("managed-autonomy-level")).toBeDisabled();
    expect(screen.queryByTestId("limits-pause")).toBeNull();
    expect(screen.getByTestId("managed-limits").querySelectorAll("button")).toHaveLength(0);
  });

  it("a failed read says so with Retry; the managed profile page shows the panel", async () => {
    setup();
    let n = 0;
    const api = fakeApi({ agentLimits: vi.fn(async () => { if (n++ === 0) throw new ApiError(500); return view(); }) });
    render(<ManagedAgentProfile api={api} agentId="a1" name="Dev" canSend onSignedOut={() => undefined} onClose={() => undefined} />);
    expect((await screen.findByTestId("managed-limits-load-error")).textContent).toContain(t("managed.limits.failed"));
    fireEvent.click(screen.getByTestId("managed-limits-retry"));
    expect(await screen.findByTestId("managed-limits-form")).toBeTruthy();
  });
});
