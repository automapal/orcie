// report_status: an agent's own one-line status, under its name in the sidebar and at the top of its Profile, as plain text.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditProfileForm } from "../../src/EditProfileForm";
import { agentReport, REPORT_MAX, reportedWhen } from "../../src/reportStatus";
import { Sidebar } from "../../src/Sidebar";
import { Api } from "../../src/api";

const AT = "2026-12-16T09:00:00.000Z";
const conv = (id: string, title: string, memberIds: string[]) =>
  ({ id, kind: "owner-dm", title, unread: 0, lastSeq: 1, lastMessageAt: AT, memberIds, lastPreview: "" }) as never;
const profile = { role: "", description: "", skills: "", startingMemory: "", instructions: "" } as never;

describe("report_status on the page", () => {
  it("reads a one-line text with a real time; anything else is no status", () => {
    expect(agentReport({ report: { text: "  Drafting the launch post  ", at: AT } })).toEqual({ text: "Drafting the launch post", at: AT });
    for (const report of [undefined, null, "x", { text: "x" }, { text: "", at: AT }, { text: "   ", at: AT }, { text: 7, at: AT }, { text: "x", at: "soon" },
      { text: "line\nbreak", at: AT }, { text: "tab\there", at: AT }, { text: "flip\u202eme", at: AT }, { text: "sep\u2028x", at: AT }])
      expect(agentReport({ report })).toBeUndefined();
    expect(agentReport(undefined)).toBeUndefined();
    const long = agentReport({ report: { text: "\u{1F600}".repeat(REPORT_MAX + 5), at: AT } })!;
    expect([...long.text]).toHaveLength(REPORT_MAX); // 199 emoji and the ellipsis, as the contract cuts; no emoji cut in half
    expect(long.text.endsWith("…")).toBe(true);
    expect(reportedWhen({ text: "x", at: AT }, new Date(AT).getTime() + 5 * 60_000)).toBe("Reported 5 min ago");
  });

  it("the sidebar shows it under the agent's name as plain text, with the whole of it and when in the row's title", () => {
    const agents = [{ id: "a1", name: "Ada", dmId: "dm1", status: "idle", report: { text: "Fixing <b>the</b> **build**", at: AT } },
      { id: "a2", name: "Bo", dmId: "dm2", status: "idle" }] as never;
    render(<Sidebar agentsLoaded agents={agents} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined}
      conversations={[conv("dm1", "Ada", ["a1"]), conv("dm2", "Bo", ["a2"])]} />);
    const rows = screen.getAllByTestId("row-report");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toBe("Fixing <b>the</b> **build**");
    expect(rows[0]!.querySelector("b, strong")).toBeNull();
    const row = rows[0]!.closest("button")!;
    expect(row.getAttribute("title")).toContain("Fixing <b>the</b> **build** (Reported ");
    expect(row).toHaveTextContent("Ada");
  });

  it("Profile shows it at the top, says the agent set it, and shows nothing without one", () => {
    const { rerender } = render(<EditProfileForm name="Ada" profile={profile} report={{ text: "Waiting on <i>review</i>", at: AT }} onSave={async () => undefined} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-report-text").textContent).toBe("Waiting on <i>review</i>");
    expect(screen.getByTestId("profile-report").querySelector("i")).toBeNull();
    expect(screen.getByTestId("profile-report-when")).toHaveTextContent(/^Reported .* by Ada\. It sets this itself; it isn't checked by you\.$/);
    rerender(<EditProfileForm name="Ada" profile={profile} onSave={async () => undefined} onCancel={() => undefined} />);
    expect(screen.queryByTestId("profile-report")).toBeNull();
  });

  it("the owner clears it from Profile; a failure says so and keeps it", async () => {
    const onClearReport = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(undefined);
    render(<EditProfileForm name="Ada" profile={profile} report={{ text: "Busy", at: AT }} onClearReport={onClearReport} onSave={async () => undefined} onCancel={() => undefined} />);
    fireEvent.click(screen.getByTestId("profile-report-clear"));
    expect(await screen.findByTestId("profile-report-clear-error")).toHaveTextContent("That didn't work. Try again.");
    fireEvent.click(screen.getByTestId("profile-report-clear"));
    await waitFor(() => expect(onClearReport).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("profile-report-clear-error")).toBeNull());
  });

  it("without a clear handler (a member's view) there is no Clear button", () => {
    render(<EditProfileForm name="Ada" profile={profile} report={{ text: "Busy", at: AT }} onSave={async () => undefined} onCancel={() => undefined} />);
    expect(screen.queryByTestId("profile-report-clear")).toBeNull();
  });

  it("clearing sends DELETE /api/agents/:id/report", async () => {
    const api = new Api();
    const f = vi.spyOn(api as unknown as { call: (...a: unknown[]) => Promise<unknown> }, "call").mockResolvedValue(undefined);
    await api.clearAgentReport("a1");
    expect(f).toHaveBeenCalledWith("DELETE", "/api/agents/a1/report");
  });
});
