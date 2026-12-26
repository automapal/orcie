// D71 on the page: Settings → Agents, one card per agent with a sudo switch. Sudo no longer touches passwords (#455): turning it
// on is one click, with no confirmation, even for an agent that holds password grants.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { AgentsSudoSection } from "../../src/AgentsSudoSection";
import type { Api } from "../../src/api";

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
    await waitFor(() => expect(screen.getByTestId("sudo-state-coder").textContent).toBe("Sudo on"));
    expect(setAgentSudo).toHaveBeenCalledWith("a1", true);
    expect((screen.getByTestId("sudo-coder") as HTMLInputElement).checked).toBe(true);
  });

  it("an agent with grants: sudo just turns on, no confirmation", async () => {
    const setAgentSudo = vi.fn(async (_id: string, on: boolean) => agent({ name: "lead", sudo: on }));
    const api = { agents: vi.fn(async () => [agent({ name: "lead" })]), setAgentSudo,
      vaultList: vi.fn(async () => [{ service: "Gmail", grantedTo: ["a1"] }]) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    fireEvent.click(await screen.findByTestId("sudo-lead"));
    await waitFor(() => expect(screen.getByTestId("sudo-state-lead").textContent).toBe("Sudo on"));
    expect(screen.queryByTestId("sudo-confirm")).toBeNull();
    expect(setAgentSudo).toHaveBeenCalledWith("a1", true);
  });

  it("owner #59: shows each agent's code-host token beside its sudo switch, by id or name prefix, and warns when sudo is on", async () => {
    const tok = (over: object) => ({ id: "v_tok0000001", service: "orcie push", account: "x", grantedTo: [], short: false, createdAt: "", updatedAt: "",
      kind: "code_host", host: "github.com", access: "write", grantPrefixes: [], excludePrefixes: [], ...over });
    const api = { agents: vi.fn(async () => [agent({ id: "a1", name: "lead", sudo: true }), agent({ id: "a2", name: "auto-dev" }), agent({ id: "a3", name: "auto-hr", role: "hr" }), agent({ id: "a4", name: "other" })]),
      setAgentSudo: vi.fn(),
      vaultList: vi.fn(async () => [tok({ grantedTo: ["a1"] }), tok({ id: "v_tok0000002", service: "reader", access: "read", grantPrefixes: ["auto-"] }), { service: "Gmail", grantedTo: ["a1"], kind: "login", grantPrefixes: [], excludePrefixes: [] }]) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    expect((await screen.findByTestId("sudo-token-lead")).textContent).toBe("orcie push (github.com, read and write) · with sudo it can read this token, so limit it to the repositories it needs, one or several but never all (on GitHub, choose “Only select repositories”; on GitLab, use a project or group access token)");
    expect(screen.getByTestId("sudo-token-auto-dev").textContent).toBe("reader (github.com, read only)");
    expect(screen.queryByTestId("sudo-token-auto-hr")).toBeNull(); // HR never gets a token
    expect(screen.queryByTestId("sudo-token-other")).toBeNull();
  });
});
