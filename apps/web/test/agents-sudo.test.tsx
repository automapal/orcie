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
    expect(screen.getByTestId("sudo-confirm").textContent).toContain("choose \"Only select repositories\"");
    fireEvent.click(screen.getByTestId("sudo-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("sudo-state-lead").textContent).toBe("Sudo on: can't use passwords"));
  });

  it("owner #59: shows each agent's code-host token beside its sudo switch, by id or name prefix, and warns when sudo is on", async () => {
    const tok = (over: object) => ({ id: "v_tok0000001", service: "orcie push", account: "x", grantedTo: [], short: false, createdAt: "", updatedAt: "",
      kind: "code_host", host: "github.com", access: "write", grantPrefixes: [], excludePrefixes: [], ...over });
    const api = { agents: vi.fn(async () => [agent({ id: "a1", name: "lead", sudo: true }), agent({ id: "a2", name: "auto-dev" }), agent({ id: "a3", name: "auto-hr", role: "hr" }), agent({ id: "a4", name: "other" })]),
      setAgentSudo: vi.fn(),
      vaultList: vi.fn(async () => [tok({ grantedTo: ["a1"] }), tok({ id: "v_tok0000002", service: "reader", access: "read", grantPrefixes: ["auto-"] }), { service: "Gmail", grantedTo: ["a1"], kind: "login", grantPrefixes: [], excludePrefixes: [] }]) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    expect((await screen.findByTestId("sudo-token-lead")).textContent).toBe("orcie push (github.com, read and write) · with sudo it could read this token, so keep it limited to one repository (on GitHub, choose \"Only select repositories\")");
    expect(screen.getByTestId("sudo-token-auto-dev").textContent).toBe("reader (github.com, read only)");
    expect(screen.queryByTestId("sudo-token-auto-hr")).toBeNull(); // HR never gets a token
    expect(screen.queryByTestId("sudo-token-other")).toBeNull();
  });

  it("the confirm lists only password grants: a code-host token keeps working under sudo", async () => {
    const setAgentSudo = vi.fn(async (_id: string, _on: boolean, confirm: boolean) => { if (!confirm) throw new ApiError(409, "sudo_has_grants"); return agent({ name: "lead", sudo: true }); });
    const api = { agents: vi.fn(async () => [agent({ name: "lead" })]), setAgentSudo,
      vaultList: vi.fn(async () => [{ service: "Gmail", grantedTo: ["a1"], kind: "login", grantPrefixes: [], excludePrefixes: [] },
        { service: "push", grantedTo: ["a1"], kind: "code_host", host: "github.com", access: "write", grantPrefixes: [], excludePrefixes: [] }]) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    fireEvent.click(await screen.findByTestId("sudo-lead"));
    expect((await screen.findByTestId("sudo-confirm")).textContent).toContain("These grants will stop working: Gmail.");
  });
});
