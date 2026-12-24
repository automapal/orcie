// Agent detail a11y [automapal-orcie-fe]: the profile tabs are ARIA tabs (roving tabindex, arrows, Home/End), and focus lands
// somewhere useful after each skills, runbook and history action instead of falling to <body>.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import type { AgentProfile, HeldProposal, ProfileVersion, RunbookSummary } from "../../src/contract";
import { EditProfileForm } from "../../src/EditProfileForm";
import { ProfileHistory } from "../../src/ProfileHistory";
import { RunbooksPanel } from "../../src/RunbooksPanel";
import { SkillsSection } from "../../src/SkillsSection";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); });
const ISO = "2026-12-18T10:00:00Z";
const PROFILE: AgentProfile = { role: "", description: "", instructions: "", skills: "", startingMemory: "" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const summary = (name: string): RunbookSummary => ({ name, bytes: 5, updatedAt: ISO });
const version = (over: Partial<ProfileVersion> = {}): ProfileVersion => ({ v: 1, at: ISO, by: "agent", field: "instructions", from: "old", to: "new", ...over });
const proposal = (over: Partial<HeldProposal> = {}): HeldProposal => ({ id: "p1", agentId: "a1", createdAt: ISO, reason: "member_input", state: "held", field: "instructions", from: "old", to: "new", ...over });

describe("detail a11y: profile tabs", () => {
  const api = { runbooks: vi.fn(async () => []), profileHistory: vi.fn(async () => []), proposals: vi.fn(async () => []) } as unknown as Api;
  const mount = () => render(<EditProfileForm name="Ada" profile={PROFILE} onSave={async () => undefined} onCancel={() => undefined} agentId="a1" api={api} onSignedOut={() => undefined} />);
  const tab = (id: string) => screen.getByTestId(`profile-tab-${id}`);

  it("one tab stop, aria-selected not aria-pressed, aria-controls only on the shown panel", () => {
    mount();
    for (const id of ["profile", "runbooks", "history"]) expect(tab(id)).not.toHaveAttribute("aria-pressed");
    expect(tab("profile")).toHaveAttribute("tabindex", "0");
    expect(tab("runbooks")).toHaveAttribute("tabindex", "-1");
    expect(tab("profile")).toHaveAttribute("aria-controls", "profile-panel-profile");
    expect(document.getElementById("profile-panel-profile")).toBeInTheDocument();
    expect(tab("history")).not.toHaveAttribute("aria-controls");
  });

  it("arrows wrap, Home and End jump, and focus follows the selection", async () => {
    mount();
    tab("profile").focus();
    fireEvent.keyDown(tab("profile"), { key: "ArrowRight" });
    expect(tab("runbooks")).toHaveFocus();
    expect(tab("runbooks")).toHaveAttribute("aria-selected", "true");
    expect(tab("runbooks")).toHaveAttribute("tabindex", "0");
    expect(tab("profile")).toHaveAttribute("tabindex", "-1");
    expect(await screen.findByTestId("profile-panel-runbooks")).toHaveAttribute("aria-labelledby", "profile-tab-runbooks");
    fireEvent.keyDown(tab("runbooks"), { key: "End" });
    expect(tab("history")).toHaveFocus();
    fireEvent.keyDown(tab("history"), { key: "ArrowRight" });
    expect(tab("profile")).toHaveFocus();
    fireEvent.keyDown(tab("profile"), { key: "ArrowLeft" });
    expect(tab("history")).toHaveFocus();
    fireEvent.keyDown(tab("history"), { key: "Home" });
    expect(tab("profile")).toHaveFocus();
    expect(tab("profile")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("profile-save")).toBeInTheDocument();
  });

  it("zh-CN: the same keys work on the translated tabs", () => {
    act(() => setLocale("zh-CN"));
    mount();
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    tab("profile").focus();
    fireEvent.keyDown(tab("profile"), { key: "ArrowLeft" });
    expect(tab("history")).toHaveFocus();
    expect(tab("history").textContent).not.toMatch(/History/);
  });
});

describe("detail a11y: skills focus", () => {
  const skill = (name: string) => ({ name, source: { kind: "user" }, description: "", files: 1, bytes: 10 });
  function fakeApi(put: () => Response) {
    return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), m = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      if (m === "PUT") return put();
      return json({ skills: [skill("pdf")], picked: [], folders: [], diff: { added: u.includes("name=") ? ["pdf/SKILL.md"] : [], changed: [], removed: [] } });
    }) as unknown as typeof fetch });
  }
  async function mount(api: Api) {
    await api.session();
    render(<SkillsSection api={api} agentId="a1" name="Ada" />);
    fireEvent.click(await screen.findByTestId("skill-pick"));
  }

  it("review moves focus to the review card, cancel back to Review, confirm to the saved note", async () => {
    await mount(fakeApi(() => json({ names: ["pdf"], folders: [], files: 1 })));
    fireEvent.click(screen.getByTestId("skills-review-open"));
    await waitFor(() => expect(screen.getByTestId("skills-review")).toHaveFocus());
    fireEvent.click(screen.getByTestId("skills-review-cancel"));
    await waitFor(() => expect(screen.getByTestId("skills-review-open")).toHaveFocus());
    fireEvent.click(screen.getByTestId("skills-review-open"));
    await waitFor(() => expect(screen.getByTestId("skills-review")).toHaveFocus());
    fireEvent.click(screen.getByTestId("skills-confirm"));
    await waitFor(() => expect(screen.getByTestId("skills-saved")).toHaveFocus());
  });

  it("a refused save moves focus to the error", async () => {
    await mount(fakeApi(() => json({ error: "refused", code: "skills_refused", refused: [{ name: "pdf", reason: "x" }] }, 409)));
    fireEvent.click(screen.getByTestId("skills-review-open"));
    fireEvent.click(await screen.findByTestId("skills-confirm"));
    await waitFor(() => expect(screen.getByTestId("skills-error")).toHaveFocus());
  });
});

describe("detail a11y: runbook focus", () => {
  function fakeApi(over: Partial<Record<"deleteRunbook" | "saveRunbook", unknown>> = {}) {
    let list = [summary("deploy")];
    return {
      runbooks: vi.fn(async () => list.slice()),
      runbook: vi.fn(async () => ({ ...summary("deploy"), text: "hello" })),
      saveRunbook: vi.fn(async (_id: string, name: string, text: string) => ({ name, text, bytes: text.length, updatedAt: ISO })),
      deleteRunbook: vi.fn(async () => { list = []; }),
      ...over,
    } as unknown as Api;
  }
  async function open(api: Api) {
    render(<RunbooksPanel api={api} agentId="a1" name="Ada" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("runbook-open"));
    await waitFor(() => expect(screen.getByTestId("runbook-text")).toHaveFocus());
  }

  it("delete ask takes focus, Escape and Cancel return it to Delete, Cancel on the editor returns it to the row", async () => {
    await open(fakeApi());
    fireEvent.click(screen.getByTestId("runbook-delete"));
    await waitFor(() => expect(screen.getByTestId("runbook-delete-cancel")).toHaveFocus());
    fireEvent.keyDown(screen.getByTestId("runbook-delete-cancel"), { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("runbook-delete")).toHaveFocus());
    expect(screen.queryByTestId("runbook-delete-ask")).toBeNull();
    fireEvent.click(screen.getByTestId("runbook-delete"));
    fireEvent.click(await screen.findByTestId("runbook-delete-cancel"));
    await waitFor(() => expect(screen.getByTestId("runbook-delete")).toHaveFocus());
    fireEvent.click(screen.getByTestId("runbook-cancel"));
    await waitFor(() => expect(screen.getByTestId("runbook-open")).toHaveFocus());
  });

  it("save and delete move focus to the note; a refusal to the error", async () => {
    await open(fakeApi());
    fireEvent.click(screen.getByTestId("runbook-save"));
    await waitFor(() => expect(screen.getByTestId("runbooks-note")).toHaveFocus());
    fireEvent.click(screen.getByTestId("runbook-delete"));
    fireEvent.click(await screen.findByTestId("runbook-delete-confirm"));
    await waitFor(() => expect(screen.getByTestId("runbooks-note")).toHaveFocus());
    expect(screen.getByTestId("runbooks-note")).toHaveTextContent("Deleted.");
  });

  it("a refused save moves focus to the error", async () => {
    await open(fakeApi({ saveRunbook: vi.fn(async () => { throw new ApiError(409, "runbook_limit"); }) }));
    fireEvent.click(screen.getByTestId("runbook-save"));
    await waitFor(() => expect(screen.getByTestId("runbooks-error")).toHaveFocus());
  });
});

describe("detail a11y: history focus", () => {
  function fakeApi(approve?: () => Promise<unknown>) {
    let held = [proposal()];
    return {
      profileHistory: vi.fn(async () => [version({ v: 2 }), version({ v: 1, from: null, to: "old" })]),
      proposals: vi.fn(async () => held.slice()),
      revertProfile: vi.fn(async (_id: string, v: number) => version({ v: 3, by: "owner", revertOf: v })),
      approveProposal: vi.fn(approve ?? (async () => { held = []; return { proposal: { ...proposal(), state: "approved", decidedAt: ISO }, version: version({ v: 3, by: "owner" }) }; })),
      rejectProposal: vi.fn(),
    } as unknown as Api;
  }

  it("approve and revert move focus to the note (the button is gone or disabled)", async () => {
    render(<ProfileHistory api={fakeApi()} agentId="a1" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("held-proposal-approve"));
    await waitFor(() => expect(screen.getByTestId("profile-history-note")).toHaveFocus());
    fireEvent.click(screen.getAllByTestId("profile-revert")[0]!);
    await waitFor(() => expect(screen.getByTestId("profile-history-note")).toHaveTextContent("Reverted"));
    await waitFor(() => expect(screen.getByTestId("profile-history-note")).toHaveFocus());
  });

  it("a stale approve moves focus to the error", async () => {
    render(<ProfileHistory api={fakeApi(async () => { throw new ApiError(409, "proposal_stale"); })} agentId="a1" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("held-proposal-approve"));
    await waitFor(() => expect(screen.getByTestId("profile-history-action-error")).toHaveFocus());
  });
});
