// [automapal-orcie-fe-3] byo-agents §9.5: the room policy in Room settings (PATCH /api/rooms/:id {policy}).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import type { RoomPolicy } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { RoomControls } from "../../src/RoomControls";
import { draftOf, draftProblems, policyOf, RoomPolicySection, type PolicyPerson } from "../../src/RoomPolicy";

afterEach(() => { act(() => setLocale("en")); });

const agents = [{ id: "a1", name: "Ada" }, { id: "a2", name: "Bo" }];
const targets = [{ id: "dm1", title: "Ada", kind: "dm" as const }, { id: "r2", title: "ops", kind: "room" as const }];
const people: PolicyPerson[] = [{ id: "p1", name: "Owner One", owner: true }, { id: "p2", name: "Mia", owner: false }];
function show(policy: RoomPolicy | undefined, onSave = vi.fn(async (_p: RoomPolicy): Promise<void> => undefined), loadPeople = vi.fn(async () => people)) {
  const view = render(<RoomPolicySection policy={policy} agents={agents} targets={targets} loadPeople={loadPeople} onSave={onSave} />);
  fireEvent.click(screen.getByTestId("room-policy-toggle"));
  return { ...view, onSave, loadPeople };
}

describe("byo §9.5 room policy", () => {
  it("drafts, checks and closes a policy; the defaults save as {}", () => {
    const d = draftOf(undefined);
    expect(d).toEqual({ assign: "anyone", people: [], agents: [], reportsTo: "", noLimit: true, maxRounds: "", stallMinutes: "5" });
    expect(policyOf(d)).toEqual({});
    expect(draftProblems(d)).toEqual({});
    const full: RoomPolicy = { assign: { people: ["p1"], agents: ["a1"] }, reportsTo: "dm1", maxRounds: 3, stallMinutes: 10 };
    expect(policyOf(draftOf(full))).toEqual(full);
    expect(policyOf(draftOf({ assign: "owners", maxRounds: null, reportsTo: null, stallMinutes: 5 }))).toEqual({ assign: "owners" });
    for (const bad of ["0", "51", "2.5", "", "x", "-1"]) expect(draftProblems({ ...d, noLimit: false, maxRounds: bad })).toEqual({ maxRounds: true });
    for (const ok of ["1", "50", " 7 "]) expect(draftProblems({ ...d, noLimit: false, maxRounds: ok })).toEqual({});
    expect(draftProblems({ ...d, noLimit: true, maxRounds: "99" })).toEqual({});
    for (const bad of ["0", "121", ""]) expect(draftProblems({ ...d, stallMinutes: bad })).toEqual({ stallMinutes: true });
    expect(draftProblems({ ...d, stallMinutes: "120" })).toEqual({});
    const many = Array.from({ length: 51 }, (_, i) => `p${i}`);
    expect(draftProblems({ ...d, assign: "list", people: many })).toEqual({ tooMany: true });
    expect(draftProblems({ ...d, assign: "anyone", people: many })).toEqual({});
  });

  it("is collapsed behind one button, labelled and described", () => {
    render(<RoomPolicySection policy={undefined} agents={agents} targets={targets} loadPeople={vi.fn(async () => people)} onSave={vi.fn()} />);
    const toggle = screen.getByTestId("room-policy-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("room-policy-form")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).toBe(screen.getByTestId("room-policy-form"));
    expect(screen.getByTestId("room-policy-form")).toHaveAccessibleName("Policy");
    expect(screen.getByTestId("room-policy-rounds")).toHaveAccessibleName("Agent-only turns before the room waits");
    expect(screen.getByTestId("room-policy-rounds")).toBeDisabled();
    expect(screen.getByTestId("room-policy-stall")).toHaveAccessibleName("Minutes before stalled work is flagged");
    expect(screen.getByTestId("room-policy-stall")).toHaveAccessibleDescription("1 to 120 minutes. The default is 5.");
    expect(screen.getByTestId("room-policy-reports")).toHaveAccessibleName("Also post reports to");
    expect(screen.getByTestId("room-policy-assign-list")).toHaveAccessibleDescription("With a list, a room owner can start work only when listed too.");
    expect(screen.getByTestId("room-policy-save")).toBeDisabled();
  });

  it("sets max rounds and reports, then saves and says so", async () => {
    const { onSave } = show(undefined);
    fireEvent.click(screen.getByTestId("room-policy-no-limit"));
    const rounds = screen.getByTestId("room-policy-rounds");
    expect(rounds).toBeEnabled();
    expect(screen.getByTestId("room-policy-save")).toBeDisabled();
    expect(rounds).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("room-policy-rounds-hint")).toHaveTextContent("Enter a whole number from 1 to 50.");
    fireEvent.change(rounds, { target: { value: "2" } });
    expect(rounds).not.toHaveAttribute("aria-invalid");
    const reports = screen.getByTestId("room-policy-reports") as HTMLSelectElement;
    expect([...reports.options].map((o) => o.textContent)).toEqual(["Nowhere (keep reports only)", "Chat: Ada", "Room: ops"]);
    fireEvent.change(reports, { target: { value: "r2" } });
    fireEvent.click(screen.getByTestId("room-policy-save"));
    await waitFor(() => expect(screen.getByTestId("room-policy-status")).toHaveTextContent("Policy saved."));
    expect(onSave).toHaveBeenCalledWith({ reportsTo: "r2", maxRounds: 2 });
  });

  it("a list loads people, marks owners and warns when no owner is listed", async () => {
    const { onSave, loadPeople } = show(undefined);
    expect(loadPeople).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("room-policy-assign-list"));
    await waitFor(() => expect(screen.getAllByTestId("room-policy-person")).toHaveLength(2));
    expect(loadPeople).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Owner One (owner)")).toBeTruthy();
    expect(screen.getByTestId("room-policy-no-owner")).toHaveTextContent("No owner is listed");
    fireEvent.click(screen.getAllByTestId("room-policy-person")[1]!);
    fireEvent.click(screen.getAllByTestId("room-policy-agent")[0]!);
    expect(screen.getByTestId("room-policy-no-owner")).toBeTruthy();
    fireEvent.click(screen.getAllByTestId("room-policy-person")[0]!);
    expect(screen.queryByTestId("room-policy-no-owner")).toBeNull();
    fireEvent.click(screen.getByTestId("room-policy-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ assign: { people: ["p2", "p1"], agents: ["a1"] } }));
  });

  it("a failed people load says so once and does not retry while the list stays open", async () => {
    const loadPeople = vi.fn(async (): Promise<PolicyPerson[]> => { throw new ApiError(500); });
    show(undefined, undefined, loadPeople);
    fireEvent.click(screen.getByTestId("room-policy-assign-list"));
    const box = screen.getByTestId("room-policy-people");
    await waitFor(() => expect(within(box).getByRole("alert")).toHaveTextContent("People could not be loaded."));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(loadPeople).toHaveBeenCalledTimes(1);
    expect(within(box).queryByRole("status")).toBeNull();
    expect(screen.queryAllByTestId("room-policy-person")).toHaveLength(0);
    expect(screen.queryByTestId("room-policy-no-owner")).toBeNull();
  });

  it("shows the server's refusals inline: bad_reports_to, another 400, and 404", async () => {
    const onSave = vi.fn<(p: RoomPolicy) => Promise<void>>()
      .mockRejectedValueOnce(new ApiError(400, "bad_reports_to"))
      .mockRejectedValueOnce(new ApiError(400))
      .mockRejectedValueOnce(new ApiError(404));
    show({ reportsTo: "gone1" }, onSave);
    const reports = screen.getByTestId("room-policy-reports") as HTMLSelectElement;
    expect(reports.value).toBe("gone1");
    expect(reports.selectedOptions[0]).toHaveTextContent("A chat or room no longer in your list");
    fireEvent.change(screen.getByTestId("room-policy-stall"), { target: { value: "9" } });
    const save = screen.getByTestId("room-policy-save");
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("room-policy-error")).toHaveTextContent("Reports can go only to one of your agent chats"));
    expect(screen.getByTestId("room-policy-error")).toHaveAttribute("role", "alert");
    expect(save).toHaveAccessibleDescription(/Reports can go only/);
    expect(reports).toHaveAccessibleDescription(/Reports can go only/);
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("room-policy-error")).toHaveTextContent("The policy was not saved."));
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("room-policy-error")).toHaveTextContent("That agent or room no longer exists."));
    expect(screen.getByTestId("room-policy-status")).toHaveTextContent("");
    expect(onSave).toHaveBeenCalledTimes(3);
  });

  it("resets to the stored policy when it changes", () => {
    const { rerender } = show(undefined);
    fireEvent.change(screen.getByTestId("room-policy-stall"), { target: { value: "30" } });
    rerender(<RoomPolicySection policy={{ maxRounds: 4 }} agents={agents} targets={targets} loadPeople={vi.fn(async () => people)} onSave={vi.fn()} />);
    expect(screen.getByTestId("room-policy-stall")).toHaveValue(5);
    expect(screen.getByTestId("room-policy-rounds")).toHaveValue(4);
    expect(screen.getByTestId("room-policy-no-limit")).not.toBeChecked();
  });

  it("speaks Chinese", () => {
    act(() => setLocale("zh-CN"));
    show(undefined);
    expect(screen.getByTestId("room-policy-toggle")).toHaveTextContent("策略");
    expect(screen.getByTestId("room-policy-assign-hint")).toHaveTextContent("房间所有者也必须在列表中");
  });

  it("sits in the room menu only when given, and never in an archived room", () => {
    const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn(), onUpdate: vi.fn() };
    const section = <span data-testid="room-policy">x</span>;
    const { rerender } = render(<RoomControls {...base} />);
    fireEvent.click(screen.getByTestId("room-menu"));
    expect(screen.queryByTestId("room-policy")).toBeNull();
    rerender(<RoomControls {...base} policy={section} />);
    expect(screen.getByTestId("room-menu-panel").contains(screen.getByTestId("room-policy"))).toBe(true);
    rerender(<RoomControls {...base} policy={section} archived />);
    expect(screen.queryByTestId("room-policy")).toBeNull();
  });
});
