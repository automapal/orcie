// D114 in the list and the chat: a host agent is tagged "Mac", greyed out while host agents are off, and a crashed session
// offers Restart (POST /api/agents/:id/restart).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HostAgentBar, hostTag } from "../src/HostAgent";
import { ApiError } from "../src/api";

const noop = () => undefined;

describe("D114: host agents shown", () => {
  it("the tag: Mac, Mac · off, Mac · stopped (warn)", () => {
    expect(hostTag({ folder: "/srv/a", state: "running" })).toEqual({ text: "Mac", title: "Runs on this Mac, as you, in /srv/a.", warn: false });
    expect(hostTag({ folder: "/srv/a", state: "crashed", off: true }).text).toBe("Mac · off");
    expect(hostTag({ folder: "/srv/a", state: "crashed" })).toMatchObject({ text: "Mac · stopped", warn: true });
  });
  it("running: the folder only", () => {
    render(<HostAgentBar host={{ folder: "/srv/a", state: "running" }} onRestart={vi.fn()} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-folder")).toHaveTextContent("in /srv/a");
    expect(screen.queryByTestId("host-agent-restart")).toBeNull();
  });
  it("off: says so, and no Restart even if crashed", () => {
    render(<HostAgentBar host={{ folder: "/srv/a", state: "crashed", off: true }} onRestart={vi.fn()} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-off")).toHaveTextContent("Settings → Safety");
    expect(screen.queryByTestId("host-agent-restart")).toBeNull();
  });
  it("crashed: Restart calls it, and a refusal reads plainly", async () => {
    const onRestart = vi.fn(async () => { throw new ApiError(409, "host_agents_off"); });
    render(<HostAgentBar host={{ folder: "/srv/a", state: "crashed" }} onRestart={onRestart} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-crashed")).toHaveTextContent("stopped twice");
    fireEvent.click(screen.getByTestId("host-agent-restart"));
    await waitFor(() => expect(onRestart).toHaveBeenCalled());
    expect(await screen.findByTestId("host-agent-error")).toHaveTextContent("Host agents are off");
  });
});
