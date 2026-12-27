import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GetStarted, stepsFor, type GetStartedState } from "../../src/GetStarted";

const fresh: GetStartedState = { twoFactorEnrolled: false, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };

describe("get started (U12)", () => {
  it("lists the steps in order (item 5: agent, message, answer before two-factor), none done on a fresh install", () => {
    const onSetUpTwoFactor = vi.fn(); const onHire = vi.fn();
    render(<GetStarted state={fresh} actions={{ onSetUpTwoFactor, onHire, onNewRoom: () => undefined }} />);
    const steps = screen.getAllByTestId("gs-step");
    expect(steps.map((s) => s.dataset.step)).toEqual(["hire", "hello", "answer", "twofa", "room", "message"]);
    expect(steps.every((s) => s.dataset.done === "false")).toBe(true);
    expect(screen.getByTestId("gs-progress")).toHaveTextContent("0 of 6 steps done");
    expect(screen.getByTestId("gs-hire")).toHaveClass("primary");
    fireEvent.click(screen.getByTestId("gs-hire"));
    expect(onHire).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("gs-twofa"));
    expect(onSetUpTwoFactor).toHaveBeenCalled();
    // With no agent yet, the message and answer steps lead to hiring one.
    expect(screen.getByTestId("gs-hello")).toHaveTextContent("Ask HR to hire");
    expect(screen.getByTestId("gs-answer")).toHaveTextContent("Ask HR to hire");
    // Every step has a button (commander on #75): with no room yet, the last one offers to make one.
    expect(screen.getByTestId("gs-message")).toHaveTextContent("Create a room");
  });
  it("checks steps off from live state and moves the highlight", () => {
    const onHire = vi.fn();
    render(<GetStarted state={{ ...fresh, twoFactorEnrolled: true }} actions={{ onHire }} />);
    expect(document.querySelector('[data-step="twofa"]')).toHaveAttribute("data-done", "true");
    expect(screen.getByTestId("gs-hire")).toHaveClass("primary");
    fireEvent.click(screen.getByTestId("gs-hire"));
    expect(onHire).toHaveBeenCalled();
  });
  it("item 5: provider → agent → first message → answer, the highlight walking them in order", () => {
    const onOpenProviders = vi.fn(); const onOpenFirstChat = vi.fn();
    const actions = { onOpenProviders, onOpenFirstChat, onHire: vi.fn() };
    const step = (id: string) => document.querySelector(`[data-step="${id}"]`)!;
    const { rerender } = render(<GetStarted state={{ ...fresh, providerSignedIn: false }} actions={actions} />);
    expect(screen.getByTestId("gs-provider")).toHaveClass("primary");
    expect(screen.getByTestId("gs-provider")).toHaveTextContent("Choose a provider");
    fireEvent.click(screen.getByTestId("gs-provider"));
    expect(onOpenProviders).toHaveBeenCalled();
    rerender(<GetStarted state={{ ...fresh, providerSignedIn: true, workers: 1, firstChat: { agentName: "Ada", stage: "none" } }} actions={actions} />);
    expect(step("hello")).toHaveTextContent("Send Ada a first message");
    expect(screen.getByTestId("gs-hello")).toHaveClass("primary");
    expect(screen.getByTestId("gs-hello")).toHaveTextContent("Message Ada");
    expect(screen.getByTestId("gs-answer")).toHaveTextContent("Open Ada");
    fireEvent.click(screen.getByTestId("gs-hello"));
    expect(onOpenFirstChat).toHaveBeenCalledTimes(1);
    rerender(<GetStarted state={{ ...fresh, providerSignedIn: true, workers: 1, firstChat: { agentName: "Ada", stage: "sent" } }} actions={actions} />);
    expect(step("hello")).toHaveAttribute("data-done", "true");
    expect(step("answer")).toHaveTextContent("Ada is working on it");
    expect(screen.getByTestId("gs-answer")).toHaveClass("primary");
    expect(screen.getByTestId("gs-answer")).toHaveTextContent("Open Ada");
    rerender(<GetStarted state={{ ...fresh, providerSignedIn: true, workers: 1, firstChat: { agentName: "Ada", stage: "answered" } }} actions={actions} />);
    expect(step("answer")).toHaveAttribute("data-done", "true");
    expect(step("twofa")).toHaveClass("next");
  });
  it("leaves out two-factor when the server doesn't offer it", () => {
    expect(stepsFor({ ...fresh, twoFactorEnrolled: undefined }, {}).map((s) => s.id)).toEqual(["hire", "hello", "answer", "room", "message"]);
  });
  it("says you're all set when every step is done", () => {
    render(<GetStarted state={{ twoFactorEnrolled: true, providerSignedIn: true, workers: 2, hasHr: true, roomsWithAgents: 1, roomsWithMessages: 1, firstChat: { agentName: "Ada", stage: "answered" } }} actions={{ onOpenOrg: () => undefined }} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're all set");
    expect(screen.queryAllByRole("button").map((b) => b.dataset.testid)).toEqual(["gs-org"]);
  });
});

describe("#75 findings", () => {
  it("counts the steps for the phone's Get started row", async () => {
    const { getStartedProgress } = await import("../../src/GetStarted");
    expect(getStartedProgress({ ...fresh, twoFactorEnrolled: true })).toEqual({ done: 1, total: 6 });
  });
});

describe("item 5: the first chat's stage", async () => {
  const { firstChatStage } = await import("../../src/firstChat");
  it("none until the owner writes; sent until an agent writes after; answered then", () => {
    expect(firstChatStage([])).toBe("none");
    expect(firstChatStage([{ seq: 1, senderRole: "agent" }])).toBe("none");
    expect(firstChatStage([{ seq: 1, senderRole: "agent" }, { seq: 2, senderRole: "owner" }])).toBe("sent");
    expect(firstChatStage([{ seq: 2, senderRole: "owner" }, { seq: 3, senderRole: "system" }])).toBe("sent");
    expect(firstChatStage([{ seq: 2, senderRole: "owner" }, { seq: 3, senderRole: "agent" }])).toBe("answered");
  });
  it("QA: any full page of the latest messages counts as answered", async () => {
    const { stageOfLatest } = await import("../../src/firstChat");
    const agentOnly = (n: number) => Array.from({ length: n }, (_, i) => ({ seq: 200 + i, senderRole: "agent" }));
    expect(stageOfLatest(agentOnly(100), 100)).toBe("answered");
    expect(stageOfLatest(agentOnly(3), 100)).toBe("none");
    expect(stageOfLatest([{ seq: 1, senderRole: "owner" }], 100)).toBe("sent");
    expect(stageOfLatest([...agentOnly(99), { seq: 400, senderRole: "owner" }], 100)).toBe("answered");
  });
});

describe("#167 phone checklist focus [automapal-orcie-frontend]", () => {
  it("the title takes focus when it opens over the sidebar (onBack set), and not on the desktop Home", () => {
    const { rerender } = render(<GetStarted state={fresh} actions={{ onHire: () => undefined }} />);
    expect(document.activeElement).toBe(document.body);
    rerender(<GetStarted state={fresh} actions={{ onHire: () => undefined }} onBack={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByTestId("gs-title"));
    expect(screen.getByTestId("gs-title")).toHaveAttribute("tabindex", "-1");
  });
});
