import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LimitsDialog, limitsErrorText } from "../../src/LimitsDialog";
import { ApiError, normalizeLimits } from "../../src/api";

const view = (over: Record<string, unknown> = {}) => normalizeLimits({ agentId: "ada", autonomy: "supervised", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 1234, usedActions: 7, resetsAt: "2026-12-05T00:00:00.000Z", ...over })!;

describe("Pause and daily limits (spec 06.2)", () => {
  it("normalizes: bad numbers or ids give nothing", () => {
    expect(view().usedActions).toBe(7);
    expect(normalizeLimits({ ...view(), usedTokens: -1 })).toBeUndefined();
    expect(normalizeLimits({ ...view(), agentId: "../x" })).toBeUndefined();
    expect(normalizeLimits({ ...view(), dailyActions: 0 })).toBeUndefined();
  });
  it("shows usage, saves only what changed (blank is the default), and refuses bad numbers before sending", async () => {
    const onSave = vi.fn(async () => view({ dailyActions: 50, effectiveDailyActions: 50 }));
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={onSave} onPause={async () => view()} onClose={() => undefined} />);
    expect(await screen.findByText("Actions today: 7 of 1,000")).toBeInTheDocument();
    expect(screen.getByTestId("limits-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("limits-actions"), { target: { value: "0" } });
    expect(screen.getByTestId("limits-invalid")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("limits-actions"), { target: { value: "1.5" } });
    expect(screen.getByTestId("limits-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("limits-actions"), { target: { value: "50" } });
    fireEvent.click(screen.getByTestId("limits-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ dailyActions: 50 }));
    expect(await screen.findByTestId("limits-saved")).toHaveTextContent("Limits saved.");
  });
  it("pauses and resumes, at any autonomy level (D42)", async () => {
    const onPause = vi.fn(async (on: boolean) => view({ paused: on }));
    const { unmount } = render(<LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={onPause} onClose={() => undefined} />);
    fireEvent.click(await screen.findByTestId("limits-pause"));
    await waitFor(() => expect(onPause).toHaveBeenCalledWith(true));
    expect(await screen.findByTestId("limits-pause")).toHaveTextContent("Resume this agent");
    expect(screen.getByTestId("limits-state")).toHaveTextContent("Ada is paused.");
    unmount();
    // D42: an agent at autonomy off can be paused too.
    render(<LimitsDialog name="Ada" load={async () => view({ autonomy: "off" })} onSave={async () => view()} onPause={onPause} onClose={() => undefined} />);
    expect(await screen.findByTestId("limits-pause")).toBeEnabled();
  });
  it("#421: with limits off it shows today's usage, no limit boxes and no Save; pause still works", async () => {
    render(<LimitsDialog name="Ada" load={async () => view({ limitsOff: true })} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />);
    expect(await screen.findByTestId("limits-usage-off")).toHaveTextContent("Today (UTC): 1,234 tokens, 7 actions (tool calls).");
    expect(screen.getByTestId("limits-state")).toHaveTextContent("Daily limits are off for now");
    expect(screen.queryByTestId("limits-tokens")).toBeNull();
    expect(screen.queryByTestId("limits-save")).toBeNull();
    expect(screen.getByTestId("limits-pause")).toBeEnabled();
  });
  it("words refusals", () => {
    expect(limitsErrorText(new ApiError(400, "bad_limits"))).toMatch(/whole numbers/);
  });
});
