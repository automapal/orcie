// #1324 [automapal-orcie-fe-2]: D125 on the page, in en and zh-CN. A member who manages an agent opens its profile from their DM
// with it: history and held proposals (Reject only; approve and revert stay the owner's) and runbooks (read only). A member who
// cannot post sees it all read-only, as does one whose Reject the server refused with 403 cannot_send.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { HeldProposal, ProfileVersion } from "../../src/contract";
import { ManagedAgentProfile } from "../../src/ManagedAgentProfile";
import { ProfileHistory, isCannotSend } from "../../src/ProfileHistory";
import { RunbooksPanel } from "../../src/RunbooksPanel";
import { ChatHeader } from "../../src/ChatHeader";
import { managedAgentOf } from "../../src/App";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const ISO = "2026-12-18T10:00:00Z";
const version = (over: Partial<ProfileVersion> = {}): ProfileVersion => ({ v: 1, at: ISO, by: "agent", field: "instructions", from: "old", to: "new", ...over });
const proposal = (over: Partial<HeldProposal> = {}): HeldProposal => ({ id: "p1", agentId: "a1", createdAt: ISO, reason: "member_input", state: "held", field: "instructions", from: "old", to: "new", ...over });
const fakeApi = (over: Record<string, unknown> = {}) => ({
  profileHistory: vi.fn(async () => [version()]),
  proposals: vi.fn(async () => [proposal()]),
  revertProfile: vi.fn(), approveProposal: vi.fn(), rejectProposal: vi.fn(async () => ({ ok: true })),
  runbooks: vi.fn(async () => [{ name: "deploy", bytes: 12, updatedAt: ISO }]),
  runbook: vi.fn(async () => ({ name: "deploy", text: "step one", bytes: 8, updatedAt: ISO })),
  saveRunbook: vi.fn(), deleteRunbook: vi.fn(),
  agentLimits: vi.fn(async () => ({ agentId: "a1", autonomy: "off", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1_000, usedTokens: 0, usedActions: 0, resetsAt: "2026-12-19T00:00:00Z" })),
  // #1317: the profile also reads the agent's work.
  tasks: vi.fn(async () => []), taskAction: vi.fn(), promises: vi.fn(async () => []), reminders: vi.fn(async () => []), activity: vi.fn(async () => []),
  usage: vi.fn(async () => ({ range: "today", people: [], agents: [], pairs: [], pricesDate: "2026-12-01" })),
  ...over,
}) as unknown as Api;

describe.each(["en", "zh-CN"] as const)("#1324 a manager's view of an agent's profile (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("shows history and proposals with Reject only: no Approve, no Revert; Reject posts and says so", async () => {
    setup();
    const api = fakeApi();
    render(<ProfileHistory api={api} agentId="a1" manager onSignedOut={() => undefined} />);
    const reject = await screen.findByTestId("held-proposal-reject");
    await screen.findByTestId("profile-version");
    expect(screen.queryByTestId("held-proposal-approve")).toBeNull();
    expect(screen.queryByTestId("profile-revert")).toBeNull();
    expect(screen.getByText(t("profile.history.managerLead"))).toBeInTheDocument();
    expect(screen.getByText(t("proposals.managerLead"))).toBeInTheDocument();
    fireEvent.click(reject);
    await waitFor(() => expect(api.rejectProposal).toHaveBeenCalledWith("a1", "p1"));
    expect(await screen.findByTestId("profile-history-note")).toHaveTextContent(t("proposals.rejected"));
  });

  it("a Reject refused with 403 cannot_send turns the page read-only and says why", async () => {
    setup();
    const api = fakeApi({ rejectProposal: vi.fn(async () => { throw new ApiError(403, "cannot_send"); }) });
    render(<ProfileHistory api={api} agentId="a1" manager onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("held-proposal-reject"));
    const note = await screen.findByTestId("profile-history-readonly");
    expect(note).toHaveTextContent(t("profile.history.readOnly"));
    await waitFor(() => expect(note).toHaveFocus());
    expect(screen.queryByTestId("held-proposal-reject")).toBeNull();
    expect(screen.queryByTestId("profile-history-action-error")).toBeNull();
    expect(screen.getByTestId("held-proposal")).toBeInTheDocument(); // still readable
  });

  it("a member who cannot post sees no Reject from the start", async () => {
    setup();
    render(<ProfileHistory api={fakeApi()} agentId="a1" manager readOnly onSignedOut={() => undefined} />);
    await screen.findByTestId("held-proposal");
    expect(screen.getByTestId("profile-history-readonly")).toHaveTextContent(t("profile.history.readOnly"));
    expect(screen.queryByTestId("held-proposal-reject")).toBeNull();
  });

  it("the owner's view is unchanged: Approve, Reject and Revert, and a 403 cannot_send is just an error", async () => {
    setup();
    const api = fakeApi({ rejectProposal: vi.fn(async () => { throw new ApiError(403, "cannot_send"); }) });
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("held-proposal-approve")).toBeInTheDocument();
    expect(await screen.findByTestId("profile-revert")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("held-proposal-reject"));
    expect(await screen.findByTestId("profile-history-action-error")).toBeInTheDocument();
    expect(screen.queryByTestId("profile-history-readonly")).toBeNull();
  });

  it("runbooks read only: no New, Save or Delete, the text cannot be typed in, and Close closes", async () => {
    setup();
    const api = fakeApi();
    render(<RunbooksPanel api={api} agentId="a1" name="Dev" readOnly onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("runbook-open"));
    const text = await screen.findByTestId("runbook-text");
    expect(text).toHaveValue("step one");
    expect(text).toHaveAttribute("readonly");
    expect(screen.queryByTestId("runbook-new")).toBeNull();
    expect(screen.queryByTestId("runbook-save")).toBeNull();
    expect(screen.queryByTestId("runbook-delete")).toBeNull();
    expect(screen.getByText(t("runbooks.managerLead", { name: "Dev" }))).toBeInTheDocument();
    const close = screen.getByTestId("runbook-cancel");
    expect(close).toHaveTextContent(t("runbooks.close"));
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByTestId("runbook-editor")).toBeNull());
    expect(api.saveRunbook).not.toHaveBeenCalled();
  });

  it("the managed profile page: titled with the agent, both panels, Back closes; read-only when the member cannot post", async () => {
    setup();
    const onClose = vi.fn();
    const { unmount } = render(<ManagedAgentProfile api={fakeApi()} agentId="a1" name="Dev" canSend onSignedOut={() => undefined} onClose={onClose} />);
    expect(screen.getByRole("region", { name: t("profile.formLabel", { name: "Dev" }) })).toBe(screen.getByTestId("managed-agent-profile"));
    expect(screen.getByTestId("managed-agent-lead")).toHaveTextContent(t("managed.profile.lead", { name: "Dev" }));
    expect(await screen.findByTestId("held-proposal-reject")).toBeInTheDocument();
    expect(await screen.findByTestId("runbook-open")).toBeInTheDocument();
    expect(screen.queryByTestId("runbook-new")).toBeNull();
    fireEvent.click(screen.getByTestId("back"));
    expect(onClose).toHaveBeenCalledTimes(1);
    // The ‹ is narrow-screen only; a wide screen closes with Close.
    expect(screen.getByTestId("managed-profile-close")).toHaveTextContent(t("managed.profile.close"));
    fireEvent.click(screen.getByTestId("managed-profile-close"));
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();
    render(<ManagedAgentProfile api={fakeApi()} agentId="a1" name="Dev" canSend={false} onSignedOut={() => undefined} onClose={onClose} />);
    await screen.findByTestId("held-proposal");
    expect(screen.getByTestId("profile-history-readonly")).toBeInTheDocument();
    expect(screen.queryByTestId("held-proposal-reject")).toBeNull();
  });

  it("the DM header offers Profile to a manager, and not over the owner's own Profile button", () => {
    setup();
    const dm = { id: "c1", kind: "member-dm", title: "Dev", unread: 0, lastSeq: 1, lastMessageAt: null, memberIds: [], lastPreview: "" } as never;
    const open = vi.fn();
    const { unmount } = render(<ChatHeader conversation={dm} working={false} onManagedProfile={open} />);
    const b = screen.getByTestId("managed-profile");
    expect(b).toHaveAccessibleName(t("header.profile"));
    fireEvent.click(b);
    expect(open).toHaveBeenCalled();
    unmount();
    render(<ChatHeader conversation={dm} working={false} />);
    expect(screen.queryByTestId("managed-profile")).toBeNull();
  });
});

describe("#1324 which agent a member's DM is with", () => {
  const managed = [{ id: "a1", name: "Dev" }, { id: "a2", name: "QA" }];
  it("matches by id, then by the DM's title (a member-dm carries no member ids); nothing for rooms or unmanaged agents", () => {
    expect(managedAgentOf({ kind: "member-dm", title: "Renamed", memberIds: ["a2"] }, managed)?.id).toBe("a2");
    expect(managedAgentOf({ kind: "member-dm", title: "Dev", memberIds: [] }, managed)?.id).toBe("a1");
    expect(managedAgentOf({ kind: "member-dm", title: "Ops", memberIds: [] }, managed)).toBeUndefined();
    expect(managedAgentOf({ kind: "room", title: "Dev", memberIds: ["a1"] }, managed)).toBeUndefined();
    expect(managedAgentOf(undefined, managed)).toBeUndefined();
  });
  it("isCannotSend is only the 403 with that code", () => {
    expect(isCannotSend(new ApiError(403, "cannot_send"))).toBe(true);
    expect(isCannotSend(new ApiError(403, "forbidden"))).toBe(false);
    expect(isCannotSend(new ApiError(404, "cannot_send"))).toBe(false);
    expect(isCannotSend(new Error("cannot_send"))).toBe(false);
  });
});
