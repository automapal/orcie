// #576 autonomous mode web slice: contract/API parsing, the autonomy confirm, runbooks, history/revert and held proposals.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, heldProposalOf, profileVersionOf, runbookOf, runbookSummariesOf } from "../../src/api";
import type { AgentProfile, HeldProposal, ProfileVersion, RunbookSummary } from "../../src/contract";
import { AgentMenu } from "../../src/AgentMenu";
import { EditProfileForm } from "../../src/EditProfileForm";
import { ProfileHistory, proposalErrorText, revertErrorText } from "../../src/ProfileHistory";
import { RunbooksPanel, runbookErrorText } from "../../src/RunbooksPanel";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); });
const ISO = "2026-12-18T10:00:00Z";
const PROFILE: AgentProfile = { role: "", description: "", instructions: "", skills: "", startingMemory: "" };
const version = (over: Partial<ProfileVersion> = {}): ProfileVersion => ({ v: 1, at: ISO, by: "agent", field: "instructions", from: "old", to: "new", ...over });
const proposal = (over: Partial<HeldProposal> = {}): HeldProposal => ({
  id: "p1", agentId: "a1", createdAt: ISO, reason: "member_input", state: "held", field: "instructions", from: "old", to: "new", ...over,
});
const summary = (name = "deploy", bytes = 5): RunbookSummary => ({ name, bytes, updatedAt: ISO });

function json(v: unknown, status = 200): Response {
  return new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
}

describe("#576 API calls and validation", () => {
  it("calls history, revert, runbooks and proposals with CSRF and drops malformed rows", async () => {
    const calls: { method: string; url: string; csrf?: string; body?: string }[] = [];
    const answers = new Map<string, unknown>([
      ["GET /api/agents/a1/profile/history", { versions: [version({ v: 2 }), { v: 0, at: ISO, by: "agent", field: "instructions", from: "", to: "" }, version({ v: 3, field: "instructions", runbook: "deploy" } as never)] }],
      ["POST /api/agents/a1/profile/revert", { version: version({ v: 3, by: "owner", from: "new", to: "old", revertOf: 2 }) }],
      ["GET /api/agents/a1/runbooks", { runbooks: [summary("deploy"), summary("Bad Name"), { name: "notes", bytes: 2, updatedAt: "not a date" }] }],
      ["GET /api/agents/a1/runbooks/deploy", { name: "deploy", text: "hello", bytes: 5, updatedAt: ISO }],
      ["PUT /api/agents/a1/runbooks/deploy", { name: "deploy", text: "hello there", bytes: 11, updatedAt: ISO }],
      ["DELETE /api/agents/a1/runbooks/deploy", { ok: true }],
      ["GET /api/agents/a1/proposals?state=held", { proposals: [proposal(), proposal({ id: "p2", agentId: "a2" }), proposal({ id: "p3", reason: "unknown" } as never)] }],
      ["POST /api/agents/a1/proposals/p1/approve", { proposal: proposal({ state: "approved", decidedAt: ISO }), version: version({ v: 4, by: "owner" }) }],
      ["POST /api/agents/a1/proposals/p1/reject", { proposal: proposal({ state: "rejected", decidedAt: ISO }) }],
    ]);
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ method, url: u, ...(headers["X-CSRF-Token"] ? { csrf: headers["X-CSRF-Token"] } : {}), ...(init?.body ? { body: String(init.body) } : {}) });
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      if (!answers.has(`${method} ${u}`)) return json({ error: "missing" }, 404);
      return json(answers.get(`${method} ${u}`));
    }) as unknown as typeof fetch });
    await api.session();
    calls.length = 0;

    expect(await api.profileHistory("a1")).toEqual([version({ v: 2 })]);
    expect(calls.at(-1)).toEqual({ method: "GET", url: "/api/agents/a1/profile/history" });
    expect(await api.revertProfile("a1", 2)).toEqual(version({ v: 3, by: "owner", from: "new", to: "old", revertOf: 2 }));
    expect(calls.at(-1)).toEqual({ method: "POST", url: "/api/agents/a1/profile/revert", csrf: "tok", body: JSON.stringify({ v: 2 }) });
    await expect(api.revertProfile("a1", 0)).rejects.toThrow();

    expect(await api.runbooks("a1")).toEqual([summary("deploy")]);
    expect(await api.runbook("a1", "deploy")).toEqual({ ...summary("deploy"), text: "hello" });
    expect(await api.saveRunbook("a1", "deploy", "hello there")).toEqual({ name: "deploy", text: "hello there", bytes: 11, updatedAt: ISO });
    expect(calls.at(-1)).toEqual({ method: "PUT", url: "/api/agents/a1/runbooks/deploy", csrf: "tok", body: JSON.stringify({ text: "hello there" }) });
    await expect(api.saveRunbook("a1", "Bad Name", "x")).rejects.toThrow();
    await expect(api.saveRunbook("a1", "deploy", "x".repeat(8193))).rejects.toThrow();
    await api.deleteRunbook("a1", "deploy");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: "/api/agents/a1/runbooks/deploy", csrf: "tok" });

    expect(await api.proposals("a1", "held")).toEqual([proposal()]);
    expect(calls.at(-1)?.url).toBe("/api/agents/a1/proposals?state=held");
    const approved = await api.approveProposal("a1", "p1");
    expect(approved.proposal.state).toBe("approved");
    expect(approved.version.v).toBe(4);
    expect(calls.at(-1)).toEqual({ method: "POST", url: "/api/agents/a1/proposals/p1/approve", csrf: "tok", body: "{}" });
    expect((await api.rejectProposal("a1", "p1")).state).toBe("rejected");
    await expect(api.approveProposal("a1", "bad id")).rejects.toThrow();
  });

  it("drops malformed history, runbook and proposal rows and keeps only the requested agent's proposals", () => {
    expect(profileVersionOf(version())).toEqual(version());
    expect(profileVersionOf({ ...version(), v: 0 })).toBeUndefined();
    expect(profileVersionOf({ ...version(), by: "member" })).toBeUndefined();
    expect(profileVersionOf({ ...version(), field: undefined, runbook: "deploy" })).toEqual({ v: 1, at: ISO, by: "agent", runbook: "deploy", from: "old", to: "new" });
    expect(profileVersionOf({ ...version(), field: undefined, runbook: "Bad Name" } as never)).toBeUndefined();
    expect(runbookSummariesOf([summary(), { name: "Bad Name", bytes: 1, updatedAt: ISO }])).toEqual([summary()]);
    expect(runbookOf({ ...summary(), text: "x" })).toEqual({ ...summary(), text: "x" });
    expect(runbookOf({ ...summary(), text: 5 })).toBeUndefined();
    expect(heldProposalOf(proposal())).toEqual(proposal());
    expect(heldProposalOf({ ...proposal(), reason: "other" } as never)).toBeUndefined();
    expect(heldProposalOf({ ...proposal(), state: "pending" } as never)).toBeUndefined();
  });

  it("words server refusals by code", () => {
    expect(runbookErrorText(new ApiError(400, "bad_runbook"))).toContain("lowercase");
    expect(runbookErrorText(new ApiError(413, "runbook_too_big"))).toContain("8192");
    expect(runbookErrorText(new ApiError(409, "runbook_limit"))).toContain("20");
    expect(runbookErrorText(new ApiError(403, "2fa_required"))).toContain("not allowed");
    expect(runbookErrorText(new ApiError(500, "boom"), "delete")).toContain("delete");
    expect(revertErrorText(new ApiError(404, "bad_version"))).toContain("no longer exists");
    expect(revertErrorText(new ApiError(400, "bad_revert"))).toContain("can't be restored");
    expect(proposalErrorText(new ApiError(409, "proposal_stale"))).toContain("target changed");
    expect(proposalErrorText(new ApiError(409, "proposal_decided"))).toContain("already decided");
    expect(proposalErrorText(new ApiError(404, "proposal_missing"))).toContain("no longer there");
  });
});

describe("#576 autonomy confirmation", () => {
  it("asks in 简体中文 before autonomous and keeps the dangerous phrase", async () => {
    act(() => setLocale("zh-CN"));
    const onAutonomy = vi.fn(async () => undefined);
    render(<AgentMenu agent={{ id: "a1", name: "Ada", autonomy: "off" }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onAutonomy }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("autonomy-autonomous"));
    expect(screen.getByTestId("autonomy-dialog")).toHaveTextContent("可以更改自己的指令和运行手册");
    expect(screen.getByTestId("autonomy-cancel")).toHaveTextContent("取消");
    fireEvent.click(screen.getByTestId("autonomy-confirm"));
    await waitFor(() => expect(onAutonomy).toHaveBeenCalledWith("a1", "autonomous"));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("已设为“完全自主”");
  });

  it("shows a failure inside the confirmation when autonomous is refused", async () => {
    const onAutonomy = vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); });
    render(<AgentMenu agent={{ id: "a1", name: "Ada", autonomy: "off" }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onAutonomy }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("autonomy-autonomous"));
    fireEvent.click(screen.getByTestId("autonomy-confirm"));
    expect(await screen.findByTestId("autonomy-error")).toHaveTextContent("Could not change autonomy");
    expect(screen.getByTestId("autonomy-dialog")).toBeInTheDocument();
  });
});

describe("#576 runbooks panel", () => {
  it("lists, opens, saves, creates and deletes runbooks", async () => {
    const list: RunbookSummary[] = [summary("deploy")];
    const api = {
      runbooks: vi.fn(async () => list.slice()),
      runbook: vi.fn(async () => ({ ...summary("deploy"), text: "hello" })),
      saveRunbook: vi.fn(async (_id: string, name: string, text: string) => ({ name, text, bytes: text.length, updatedAt: ISO })),
      deleteRunbook: vi.fn(async () => undefined),
    } as unknown as Api;
    render(<RunbooksPanel api={api} agentId="a1" name="Ada" onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("runbook-row")).toHaveTextContent("deploy");
    fireEvent.click(screen.getByTestId("runbook-open"));
    await waitFor(() => expect(screen.getByTestId("runbook-text")).toHaveValue("hello"));
    fireEvent.change(screen.getByTestId("runbook-text"), { target: { value: "new text" } });
    expect(screen.getByTestId("runbook-bytes")).toHaveTextContent("8 / 8192 bytes");
    fireEvent.click(screen.getByTestId("runbook-save"));
    await waitFor(() => expect(api.saveRunbook).toHaveBeenCalledWith("a1", "deploy", "new text"));
    expect(await screen.findByTestId("runbooks-note")).toHaveTextContent("Saved.");

    fireEvent.click(screen.getByTestId("runbook-new"));
    fireEvent.change(screen.getByTestId("runbook-name"), { target: { value: "Bad Name" } });
    expect(screen.getByTestId("runbook-name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("runbook-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("runbook-name"), { target: { value: "release" } });
    fireEvent.change(screen.getByTestId("runbook-text"), { target: { value: "steps" } });
    fireEvent.click(screen.getByTestId("runbook-save"));
    await waitFor(() => expect(api.saveRunbook).toHaveBeenLastCalledWith("a1", "release", "steps"));
    await waitFor(() => expect(screen.getAllByTestId("runbook-row").map((r) => r.getAttribute("data-name"))).toContain("release"));

    fireEvent.change(screen.getByTestId("runbook-text"), { target: { value: "x".repeat(8193) } });
    expect(screen.getByTestId("runbook-bytes")).toHaveAttribute("data-over", "true");
    expect(screen.getByTestId("runbook-save")).toBeDisabled();

    fireEvent.click(screen.getByTestId("runbook-delete"));
    expect(screen.getByTestId("runbook-delete-ask")).toHaveTextContent("Delete runbook release?");
    fireEvent.click(screen.getByTestId("runbook-delete-confirm"));
    await waitFor(() => expect(api.deleteRunbook).toHaveBeenCalledWith("a1", "release"));
    expect(await screen.findByTestId("runbooks-note")).toHaveTextContent("Deleted.");
    expect(screen.queryByTestId("runbook-row")?.getAttribute("data-name")).not.toBe("release");
  });

  it("shows the server's refusal in its own words", async () => {
    const api = {
      runbooks: vi.fn(async () => [summary("deploy")]),
      runbook: vi.fn(async () => ({ ...summary("deploy"), text: "hello" })),
      saveRunbook: vi.fn(async () => { throw new ApiError(409, "runbook_limit"); }),
      deleteRunbook: vi.fn(async () => undefined),
    } as unknown as Api;
    render(<RunbooksPanel api={api} agentId="a1" name="Ada" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("runbook-open"));
    await waitFor(() => expect(screen.getByTestId("runbook-text")).toHaveValue("hello"));
    fireEvent.click(screen.getByTestId("runbook-save"));
    expect(await screen.findByTestId("runbooks-error")).toHaveTextContent("at most 20 runbooks");
  });
});

describe("#576 history, revert and held proposals", () => {
  it("reverts a version and approves or rejects held edits, then refreshes both lists", async () => {
    let versions: ProfileVersion[] = [version({ v: 2, to: "new" }), version({ v: 1, from: null, to: "old" })];
    let held: HeldProposal[] = [proposal(), proposal({ id: "p2", reason: "tainted", field: undefined, runbook: "deploy", from: null, to: "hello" } as never)];
    const api = {
      profileHistory: vi.fn(async () => versions.slice()),
      proposals: vi.fn(async () => held.slice()),
      revertProfile: vi.fn(async (_id: string, v: number) => { const nv = version({ v: 3, by: "owner", from: "new", to: "old", revertOf: v }); versions = [nv, ...versions]; return nv; }),
      approveProposal: vi.fn(async (_id: string, pid: string) => {
        const p = { ...held.find((x) => x.id === pid)!, state: "approved" as const, decidedAt: ISO };
        held = held.filter((x) => x.id !== pid);
        const nv = version({ v: 4, by: "owner", to: "new" });
        versions = [nv, ...versions];
        return { proposal: p, version: nv };
      }),
      rejectProposal: vi.fn(async (_id: string, pid: string) => {
        const p = { ...held.find((x) => x.id === pid)!, state: "rejected" as const, decidedAt: ISO };
        held = held.filter((x) => x.id !== pid);
        return p;
      }),
    } as unknown as Api;
    const onApplied = vi.fn();
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} onApplied={onApplied} />);
    expect((await screen.findAllByTestId("profile-version")).length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("profile-version")).toHaveLength(2);
    expect(screen.getAllByTestId("held-proposal")).toHaveLength(2);
    expect(screen.getByText("Runbook deploy")).toBeInTheDocument();
    expect(screen.getAllByTestId("held-proposal-reason")[1]).toHaveTextContent("tainted");

    fireEvent.click(screen.getAllByTestId("held-proposal-approve")[0]);
    await waitFor(() => expect(api.approveProposal).toHaveBeenCalledWith("a1", "p1"));
    expect(await screen.findByTestId("profile-history-note")).toHaveTextContent("Approved");
    await waitFor(() => expect(screen.getAllByTestId("held-proposal")).toHaveLength(1));
    expect(onApplied).toHaveBeenCalledWith(expect.objectContaining({ v: 4 }));

    fireEvent.click(screen.getByTestId("held-proposal-reject"));
    await waitFor(() => expect(api.rejectProposal).toHaveBeenCalledWith("a1", "p2"));
    await waitFor(() => expect(screen.queryByTestId("held-proposal")).toBeNull());
    expect(screen.getByTestId("held-proposals-empty")).toBeInTheDocument();

    const revertButton = screen.getAllByTestId("profile-revert").find((b) => b.getAttribute("data-v") === "1")!;
    fireEvent.click(revertButton);
    await waitFor(() => expect(api.revertProfile).toHaveBeenCalledWith("a1", 1));
    await waitFor(() => expect(screen.getByTestId("profile-history-note")).toHaveTextContent("Reverted to before version 1"));
    await waitFor(() => expect(screen.getAllByTestId("profile-version")).toHaveLength(4));
  });

  it("a proposal event refetches the held list so Approve and Reject appear without a reload", async () => {
    let held: HeldProposal[] = [];
    const api = {
      profileHistory: vi.fn(async () => [version()]),
      proposals: vi.fn(async () => held),
    } as unknown as Api;
    const view = (n: number) => <ProfileHistory api={api} agentId="a1" proposalChanges={n} onSignedOut={() => undefined} />;
    const { rerender } = render(view(0));
    expect(await screen.findByTestId("held-proposals-empty")).toBeInTheDocument();
    held = [proposal()];
    rerender(view(1));
    expect(await screen.findByTestId("held-proposal-approve")).toBeInTheDocument();
    expect(screen.getByTestId("held-proposal-reject")).toBeInTheDocument();
  });

  it("shows a stale proposal refusal without removing the row", async () => {
    const api = {
      profileHistory: vi.fn(async () => [version()]),
      proposals: vi.fn(async () => [proposal()]),
      revertProfile: vi.fn(),
      approveProposal: vi.fn(async () => { throw new ApiError(409, "proposal_stale"); }),
      rejectProposal: vi.fn(),
    } as unknown as Api;
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("held-proposal-approve"));
    expect(await screen.findByTestId("profile-history-action-error")).toHaveTextContent("target changed");
    expect(screen.getByTestId("held-proposal")).toBeInTheDocument();
  });

  it("shows the tabs on the owner profile and keeps the default profile tab", async () => {
    const api = {
      runbooks: vi.fn(async () => []), profileHistory: vi.fn(async () => []), proposals: vi.fn(async () => []),
    } as unknown as Api;
    render(<EditProfileForm name="Ada" profile={PROFILE} onSave={async () => undefined} onCancel={() => undefined} agentId="a1" api={api} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("profile-tab-profile")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("profile-save")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("profile-tab-runbooks"));
    expect(await screen.findByTestId("runbooks-empty")).toHaveTextContent("Ada has no runbooks yet.");
    fireEvent.click(screen.getByTestId("profile-tab-history"));
    expect(await screen.findByTestId("profile-history-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("profile-tab-profile"));
    expect(screen.getByTestId("profile-save")).toBeInTheDocument();
  });
});
