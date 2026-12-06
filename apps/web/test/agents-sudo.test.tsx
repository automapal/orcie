// D71 on the page: Settings → Agents, one card per agent with a sudo switch (off for a new agent). Turning it on for an agent
// that holds password grants first lists the grants that stop working; the card says plainly what sudo costs.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { AgentsSudoSection } from "../src/AgentsSudoSection";
import { ApiError, type Api } from "../src/api";

const agent = (over: Partial<AgentView>): AgentView => ({ id: "a1", name: "coder", kind: "container", sudo: false, ...over } as AgentView);

describe("Settings: Agents (sudo)", () => {
  it("shows a card per agent with a switch and its state, and turns sudo on", async () => {
    const setAgentSudo = vi.fn(async (_id: string, on: boolean) => agent({ sudo: on }));
    const api = { agents: vi.fn(async () => [agent({})]), setAgentSudo, vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const sw = await screen.findByRole("switch", { name: "Sudo for coder in its own container" });
    expect(sw).toBe(screen.getByTestId("sudo-coder"));
    expect(screen.getByTestId("sudo-state-coder").textContent).toBe("No sudo");
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByTestId("sudo-state-coder").textContent).toBe("Sudo on: can't use passwords"));
    expect(setAgentSudo).toHaveBeenCalledWith("a1", true, false);
    expect((screen.getByTestId("sudo-coder") as HTMLInputElement).checked).toBe(true);
  });

  it("an agent with grants: lists the grants that stop working before turning sudo on", async () => {
    const setAgentSudo = vi.fn(async (_id: string, on: boolean, confirm: boolean) => {
      if (!confirm) throw new ApiError(409, "sudo_has_grants");
      return agent({ name: "lead", sudo: on });
    });
    const api = { agents: vi.fn(async () => [agent({ name: "lead" })]), setAgentSudo,
      vaultList: vi.fn(async () => [{ service: "Gmail", grantedTo: ["a1"] }]) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    fireEvent.click(await screen.findByTestId("sudo-lead"));
    expect((await screen.findByTestId("sudo-confirm")).textContent).toContain("These grants will stop working: Gmail.");
    fireEvent.click(screen.getByTestId("sudo-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("sudo-state-lead").textContent).toBe("Sudo on: can't use passwords"));
  });
});
