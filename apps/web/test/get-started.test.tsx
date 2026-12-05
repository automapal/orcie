import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GetStarted, stepsFor, type GetStartedState } from "../src/GetStarted";

const fresh: GetStartedState = { twoFactorEnrolled: false, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };

describe("get started (U12)", () => {
  it("lists the four steps in order, none done on a fresh install, and the first is the next one", () => {
    const onSetUpTwoFactor = vi.fn();
    render(<GetStarted state={fresh} actions={{ onSetUpTwoFactor, onHire: () => undefined, onNewRoom: () => undefined }} />);
    const steps = screen.getAllByTestId("gs-step");
    expect(steps.map((s) => s.dataset.step)).toEqual(["twofa", "hire", "room", "message"]);
    expect(steps.every((s) => s.dataset.done === "false")).toBe(true);
    expect(screen.getByTestId("gs-progress")).toHaveTextContent("0 of 4 steps done");
    expect(screen.getByTestId("gs-twofa")).toHaveClass("primary");
    fireEvent.click(screen.getByTestId("gs-twofa"));
    expect(onSetUpTwoFactor).toHaveBeenCalled();
    // Every step has a button (commander on #75): with no room yet, the last one offers to make one.
    expect(screen.getByTestId("gs-message")).toHaveTextContent("Create a room");
  });
  it("checks steps off from live state and moves the highlight", () => {
    const onHire = vi.fn();
    render(<GetStarted state={{ ...fresh, twoFactorEnrolled: true }} actions={{ onHire }} />);
    expect(screen.getAllByTestId("gs-step")[0]).toHaveAttribute("data-done", "true");
    expect(screen.getByTestId("gs-hire")).toHaveClass("primary");
    fireEvent.click(screen.getByTestId("gs-hire"));
    expect(onHire).toHaveBeenCalled();
  });
  it("leaves out two-factor when the server doesn't offer it", () => {
    expect(stepsFor({ ...fresh, twoFactorEnrolled: undefined }, {}).map((s) => s.id)).toEqual(["hire", "room", "message"]);
  });
  it("says you're all set when every step is done", () => {
    render(<GetStarted state={{ twoFactorEnrolled: true, workers: 2, hasHr: true, roomsWithAgents: 1, roomsWithMessages: 1 }} actions={{ onOpenOrg: () => undefined }} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're all set");
    expect(screen.queryAllByRole("button").map((b) => b.dataset.testid)).toEqual(["gs-org"]);
  });
});

describe("#75 findings", () => {
  it("counts the steps for the phone's Get started row", async () => {
    const { getStartedProgress } = await import("../src/GetStarted");
    expect(getStartedProgress({ ...fresh, twoFactorEnrolled: true })).toEqual({ done: 1, total: 4 });
  });
});
