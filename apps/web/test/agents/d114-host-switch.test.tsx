// D114 on the page: the host-agents switch. Off by default, asks once with the warning, first owner only (read-only for a
// co-owner), says when two-step is needed, and hides when the server doesn't serve it.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HostAgentsSection } from "../../src/HostAgentsSection";
import { ApiError } from "../../src/api";

describe("D114: host agents switch", () => {
  it("off; turning on asks first, then calls PUT on", async () => {
    const setHostAgents = vi.fn(async () => ({ on: true, since: "2026-12-13T20:00:00Z" }));
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false })), setHostAgents }} onSignedOut={() => undefined} />);
    const sw = await screen.findByTestId("host-agents-switch");
    expect(screen.getByTestId("host-agents-state")).toHaveTextContent("Off");
    fireEvent.click(sw);
    expect(screen.getByTestId("host-agents-confirm")).toHaveTextContent("runs as you");
    expect(setHostAgents).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("host-agents-confirm-yes"));
    await waitFor(() => expect(setHostAgents).toHaveBeenCalledWith(true));
    expect(await screen.findByTestId("host-agents-state")).toHaveTextContent("On since");
  });
  it("turning off doesn't ask and says the sessions ended", async () => {
    const setHostAgents = vi.fn(async () => ({ on: false }));
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: true })), setHostAgents }} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("host-agents-switch"));
    await waitFor(() => expect(setHostAgents).toHaveBeenCalledWith(false));
    expect(await screen.findByTestId("host-agents-note")).toHaveTextContent("Every host session has ended");
  });
  it("needs two-step: says so", async () => {
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false })), setHostAgents: vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); }) }} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("host-agents-switch"));
    fireEvent.click(screen.getByTestId("host-agents-confirm-yes"));
    expect(await screen.findByTestId("host-agents-note")).toHaveTextContent("two-step");
  });
  it("a co-owner sees it read-only", async () => {
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false })), setHostAgents: vi.fn() }} onSignedOut={() => undefined} readOnly />);
    expect(await screen.findByTestId("host-agents-switch")).toBeDisabled();
    expect(screen.getByTestId("host-agents-first-owner")).toBeInTheDocument();
  });
  it("not served: nothing shows", async () => {
    const hostAgents = vi.fn(async () => undefined);
    const { container } = render(<HostAgentsSection api={{ hostAgents, setHostAgents: vi.fn() }} onSignedOut={() => undefined} />);
    await waitFor(() => expect(hostAgents).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("[data-testid=host-agents-section]")).toBeNull());
  });
});

describe("Windows audit m2: host agents on Windows", () => {
  it("says they need macOS or Linux, with no switch", async () => {
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false, unavailable: true as const, platform: "win32" as const })), setHostAgents: vi.fn() }} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("host-agents-unavailable")).toHaveTextContent("need macOS or Linux");
    expect(screen.queryByTestId("host-agents-switch")).toBeNull();
  });
  it("D121 head 4: shows the browser isolation note, the same words as doctor", async () => {
    const { WINDOWS_ISOLATION_NOTE } = await import("../../../../packages/server/src/cli/fleet.js");
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false, unavailable: true as const, platform: "win32" as const })), setHostAgents: vi.fn() }} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("windows-isolation")).toHaveTextContent(WINDOWS_ISOLATION_NOTE);
    expect(screen.getByTestId("host-agents-section")).toHaveTextContent("Agents on this computer (no container)");
    expect(screen.getByTestId("host-agents-section")).not.toHaveTextContent("this Mac");
  });
});

describe("D117: host agents on a server install", () => {
  it("says they aren't available here, with no switch", async () => {
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false, unavailable: true as const })), setHostAgents: vi.fn() }} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("host-agents-unavailable")).toHaveTextContent("server install");
    expect(screen.queryByTestId("host-agents-switch")).toBeNull();
    expect(screen.queryByTestId("windows-isolation")).toBeNull();
  });
  it("a 409 host_agents_unavailable on turning on switches to that line", async () => {
    render(<HostAgentsSection api={{ hostAgents: vi.fn(async () => ({ on: false })), setHostAgents: vi.fn(async () => { throw new ApiError(409, "host_agents_unavailable"); }) }} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("host-agents-switch"));
    fireEvent.click(screen.getByTestId("host-agents-confirm-yes"));
    expect(await screen.findByTestId("host-agents-unavailable")).toBeInTheDocument();
  });
});
