import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PauseBanner, PauseButton, pauseErrorText } from "../src/PauseControls";
import { AgentMenu } from "../src/AgentMenu";
import { ApiError, normalizeAutonomy } from "../src/api";
import { applyEvent, initialState } from "../src/stream-state";

describe("Pause all (U8)", () => {
  it("pauses in one click, with no question asked", async () => {
    const onPause = vi.fn(async () => undefined);
    render(<PauseButton paused={false} onPause={onPause} />);
    fireEvent.click(screen.getByTestId("pause-all"));
    await waitFor(() => expect(onPause).toHaveBeenCalledTimes(1));
  });
  it("shows a Paused tag instead of the button while paused", () => {
    render(<PauseButton paused onPause={async () => undefined} />);
    expect(screen.queryByTestId("pause-all")).toBeNull();
    expect(screen.getByTestId("paused-tag")).toHaveTextContent("Paused");
  });
  it("shows the client's own text when pausing fails", async () => {
    render(<PauseButton paused={false} onPause={async () => { throw new ApiError(500, "internal"); }} />);
    fireEvent.click(screen.getByTestId("pause-all"));
    expect(await screen.findByTestId("pause-error")).toHaveTextContent("Could not pause. Try again, or stop agents one by one.");
    
  });
  it("banner: hidden when not paused, Resume when paused, 2FA refusal worded", async () => {
    const { rerender } = render(<PauseBanner state={{ paused: false }} onResume={async () => undefined} />);
    expect(screen.queryByTestId("pause-banner")).toBeNull();
    const onResume = vi.fn(async () => { throw new ApiError(403, "2fa_required"); });
    rerender(<PauseBanner state={{ paused: true, since: "2026-12-04T10:00:00Z" }} onResume={onResume} />);
    expect(screen.getByTestId("pause-banner")).toHaveTextContent("All agents are paused since");
    fireEvent.click(screen.getByTestId("resume-all"));
    expect(await screen.findByTestId("pause-error")).toHaveTextContent("two-factor code first, then resume again");
  });
  it("words a 2FA refusal for the action that was refused", () => {
    expect(pauseErrorText(new ApiError(403, "2fa_required"), "pause")).toContain("then pause again");
  });
  it("words 501 and permissions", () => {
    expect(pauseErrorText(new ApiError(501, "not_implemented"), "pause")).toBe("This server can't do that yet.");
    expect(pauseErrorText(new ApiError(403, "forbidden"), "resume")).toBe("You are not allowed to do that.");
  });
  it("the pause stream event sets and clears the state; since must be a string", () => {
    let s = applyEvent(initialState(), { id: 1, type: "pause", paused: true, since: "2026-12-04T10:00:00Z" } as never);
    expect(s.pause).toEqual({ paused: true, since: "2026-12-04T10:00:00Z" });
    s = applyEvent(s, { id: 2, type: "pause", paused: false } as never);
    expect(s.pause).toEqual({ paused: false });
    s = applyEvent(s, { id: 3, type: "pause", paused: "yes", since: 5 } as never);
    expect(s.pause).toEqual({ paused: false });
    s = applyEvent(s, { id: 4, type: "pause", paused: true, since: "not a date" } as never);
    expect(s.pause).toEqual({ paused: true });
  });
});

describe("autonomy (U8)", () => {
  it("unknown or missing levels read as off", () => {
    expect(normalizeAutonomy(undefined)).toBe("off");
    expect(normalizeAutonomy("root")).toBe("off");
    expect(normalizeAutonomy("supervised")).toBe("supervised");
  });
  it("sets supervised from the menu; autonomous is shown but disabled", async () => {
    const onAutonomy = vi.fn(async () => undefined);
    render(<AgentMenu agent={{ id: "w1", name: "Writer", autonomy: "off" }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onAutonomy }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.getByTestId("autonomy-off")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("autonomy-autonomous")).toBeDisabled();
    fireEvent.click(screen.getByTestId("autonomy-supervised"));
    await waitFor(() => expect(onAutonomy).toHaveBeenCalledWith("w1", "supervised"));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("Writer is set to Supervised.");
  });
});
