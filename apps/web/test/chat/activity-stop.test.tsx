// [automapal-orcie-fe] #208: each working agent in the live activity row has its own Stop, owner only, no confirm.
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ActivityRow, type WorkingAgent } from "../../src/ActivityRow";

const ada: WorkingAgent = { agentId: "ada", name: "ada", calls: [] };
const bo: WorkingAgent = { agentId: "bo", name: "bo", calls: [{ id: "c1", tool: "web_search", summary: "x", startedAt: new Date().toISOString(), done: false }] };
const stopOf = (name: string) => within(screen.getByText(name, { selector: ".who" }).closest(".activity-agent") as HTMLElement).getByTestId("activity-stop");

describe("ActivityRow: Stop per agent (#208)", () => {
  it("no Stop without onStop (a member's view)", () => {
    render(<ActivityRow working={[ada, bo]} />);
    expect(screen.queryByTestId("activity-stop")).toBeNull();
  });

  it("stops that agent only, at once, and reads Stopping… until it leaves the row", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const onStop = vi.fn(async () => undefined);
    const { rerender } = render(<ActivityRow working={[ada, bo]} onStop={onStop} />);
    expect(screen.getAllByTestId("activity-stop")).toHaveLength(2);
    await act(async () => { fireEvent.click(stopOf("bo")); });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith("bo");
    expect(confirm).not.toHaveBeenCalled();
    expect(stopOf("bo")).toHaveTextContent("Stopping…");
    // #390 [automapal-orcie-fe-3]: busy is aria-disabled (focus stays on it), not disabled.
    expect(stopOf("bo")).toHaveAttribute("aria-disabled", "true");
    expect(stopOf("ada")).toHaveTextContent(/^Stop$/);
    expect(stopOf("ada")).toBeEnabled();
    // The transcript starts open (DSH-like); clicking Stop doesn't toggle it.
    expect(within(screen.getByText("bo", { selector: ".who" }).closest(".activity-agent") as HTMLElement).getByTestId("activity-toggle")).toHaveAttribute("aria-expanded", "true");
    // bo has stopped and left the row; its next turn gets a fresh Stop.
    rerender(<ActivityRow working={[ada]} onStop={onStop} />);
    await act(async () => {});
    rerender(<ActivityRow working={[ada, bo]} onStop={onStop} />);
    expect(stopOf("bo")).toHaveTextContent(/^Stop$/);
    expect(stopOf("bo")).toBeEnabled();
    confirm.mockRestore();
  });

  it("a stop that fails can be clicked again", async () => {
    const onStop = vi.fn(async () => { throw new Error("offline"); });
    render(<ActivityRow working={[ada]} onStop={onStop} />);
    await act(async () => { fireEvent.click(stopOf("ada")); });
    expect(stopOf("ada")).toHaveTextContent(/^Stop$/);
    expect(stopOf("ada")).toBeEnabled();
    await act(async () => { fireEvent.click(stopOf("ada")); });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("names the agent for screen readers", () => {
    render(<ActivityRow working={[ada]} onStop={async () => undefined} />);
    expect(screen.getByRole("button", { name: "Stop ada" })).toBeInTheDocument();
  });
});
