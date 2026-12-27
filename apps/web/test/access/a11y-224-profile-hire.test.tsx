// #224 [automapal-orcie-frontend]: profile history, the edit-profile form and the hire form for keyboard and screen-reader
// users, in en and zh-CN. An open <details> closes on Escape with focus back on its summary (native <details> ignores
// Escape); an approve/reject button says which change it is for; a disabled Save/Hire and a bad field point at the text
// that explains them; loading lines are announced.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import type { AgentProfile, HeldProposal, ProfileVersion } from "../../src/contract";
import { EditProfileForm } from "../../src/EditProfileForm";
import { HireForm } from "../../src/HireForm";
import { ProfileHistory } from "../../src/ProfileHistory";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const ISO = "2026-12-18T10:00:00Z";
const PROFILE: AgentProfile = { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" };
const version = (over: Partial<ProfileVersion> = {}): ProfileVersion => ({ v: 1, at: ISO, by: "agent", field: "instructions", from: "old", to: "new", ...over });
const proposal = (over: Partial<HeldProposal> = {}): HeldProposal => ({ id: "p1", agentId: "a1", createdAt: ISO, reason: "member_input", state: "held", field: "instructions", from: "old", to: "new", ...over });
const fakeApi = () => ({
  profileHistory: vi.fn(async () => [version({ v: 1 })]),
  proposals: vi.fn(async () => [proposal(), proposal({ id: "p2", field: "skills" })]),
  revertProfile: vi.fn(), approveProposal: vi.fn(), rejectProposal: vi.fn(),
}) as unknown as Api;
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

describe.each(["en", "zh-CN"] as const)("#224 profile and hire a11y (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("profile history: Escape closes an open diff onto its summary; approve/reject name their change; loading is a status", async () => {
    setup();
    render(<ProfileHistory api={fakeApi()} agentId="a1" onSignedOut={() => undefined} />);
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    const rows = await screen.findAllByTestId("held-proposal");
    expect(rows).toHaveLength(2);
    const approves = screen.getAllByTestId("held-proposal-approve");
    expect(approves[0]!.getAttribute("aria-describedby")).not.toBe(approves[1]!.getAttribute("aria-describedby"));
    for (const b of [...approves, ...screen.getAllByTestId("held-proposal-reject")]) expect(described(b)).not.toBe("");
    const details = rows[0]!.querySelector("details")!;
    const summary = details.querySelector("summary")!;
    details.open = true;
    summary.focus();
    escape();
    expect(details.open).toBe(false);
    expect(summary).toHaveFocus();
    escape(); // a closed one leaves Escape alone
    expect(details.open).toBe(false);
  });

  it("edit profile: Escape closes the instructions section; a disabled Save points at why", () => {
    setup();
    render(<EditProfileForm name="Ada" profile={PROFILE} onSave={async () => undefined} onCancel={() => undefined} />);
    const section = screen.getByTestId("profile-instructions-section") as HTMLDetailsElement;
    section.open = true;
    screen.getByTestId("profile-instructions").focus();
    escape();
    expect(section.open).toBe(false);
    expect(section.querySelector("summary")).toHaveFocus();
    const save = screen.getByTestId("profile-save");
    expect(save).toBeDisabled();
    expect(described(save)).toBe(screen.getByTestId("profile-save-why").textContent);
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Editor" } });
    expect(save).toBeEnabled();
    expect(save).not.toHaveAttribute("aria-describedby");
  });

  it("hire: a bad or taken name and a disabled Hire point at their text; the preview closes on Escape", () => {
    setup();
    render(<HireForm agents={[]} takenNames={["Bo"]} side onDone={() => undefined} onSkip={() => undefined} onCancel={() => undefined} />);
    const name = screen.getByTestId("hire-name"), submit = screen.getByTestId("hire-submit");
    expect(described(submit)).toBe(screen.getByTestId("hire-why").textContent);
    fireEvent.change(name, { target: { value: "a/b" } });
    expect(described(name)).toBe(screen.getByTestId("hire-name-error").textContent);
    fireEvent.change(name, { target: { value: "bo" } });
    expect(described(name)).toBe(screen.getByTestId("hire-name-error").textContent);
    fireEvent.change(name, { target: { value: "Cy" } });
    expect(name).not.toHaveAttribute("aria-describedby");
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Designer" } });
    expect(submit).not.toHaveAttribute("aria-describedby");
    const preview = screen.getByTestId("hire-preview") as HTMLDetailsElement;
    preview.open = true;
    preview.querySelector("summary")!.focus();
    escape();
    expect(preview.open).toBe(false);
    expect(preview.querySelector("summary")).toHaveFocus();
  });
});
