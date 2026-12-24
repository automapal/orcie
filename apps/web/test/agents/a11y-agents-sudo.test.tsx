// [automapal-orcie-frontend] Settings → Agents (AgentsSudoSection) a11y: the switch is described by its token line, the list is
// named by the heading, a switch saved during a slow load isn't overwritten by that load, and a failed load doesn't leave
// "Loading…" up forever.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { AgentsSudoSection } from "../../src/AgentsSudoSection";
import type { Api } from "../../src/api";

const agent = (over: Partial<AgentView>): AgentView => ({ id: "a1", name: "coder", kind: "container", sudo: false, ...over } as AgentView);
const description = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? `#${id} missing`).join(" ");
const tok = { id: "v_tok0000001", service: "orcie push", account: "x", grantedTo: ["a1"], short: false, createdAt: "", updatedAt: "",
  kind: "code_host", host: "github.com", access: "write", grantPrefixes: [], excludePrefixes: [] };

describe("Settings: Agents (sudo) a11y", () => {
  it("names the list by its heading and describes a switch by its token line, with the warning once sudo is on", async () => {
    const api = { agents: vi.fn(async () => [agent({}), agent({ id: "a2", name: "plain" })]),
      setAgentSudo: vi.fn(async (_id: string, on: boolean) => agent({ sudo: on })), vaultList: vi.fn(async () => [tok]) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    await screen.findByTestId("sudo-token-coder");
    expect(screen.getByRole("list", { name: "Agents" })).toBe(screen.getByTestId("sudo-agents"));
    const sw = screen.getByTestId("sudo-coder");
    expect(description(sw)).toBe("orcie push (github.com, read and write)");
    expect(screen.getByTestId("sudo-plain").hasAttribute("aria-describedby")).toBe(false);
    fireEvent.click(sw);
    await waitFor(() => expect(description(screen.getByTestId("sudo-coder"))).toContain("with sudo it could read this token"));
    expect(screen.getByTestId("sudo-note").getAttribute("role")).toBe("status");
  });

  it("a switch saved while the list is still loading isn't undone when the older list arrives", async () => {
    let release: (v: AgentView[]) => void = () => undefined;
    const agents = vi.fn()
      .mockResolvedValueOnce([agent({})])
      .mockImplementationOnce(() => new Promise<AgentView[]>((r) => { release = r; }));
    const api = { agents, setAgentSudo: vi.fn(async (_id: string, on: boolean) => agent({ sudo: on })), vaultList: vi.fn(async () => []) } as unknown as Api;
    const { rerender } = render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    await screen.findByTestId("sudo-coder");
    // A second load (new props) is slow; the owner turns sudo on meanwhile.
    rerender(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault={false} />);
    await waitFor(() => expect(agents).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId("sudo-coder"));
    await waitFor(() => expect(screen.getByTestId("sudo-state-coder").textContent).toBe("Sudo on"));
    release([agent({ sudo: false })]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("sudo-state-coder").textContent).toBe("Sudo on");
    expect((screen.getByTestId("sudo-coder") as HTMLInputElement).checked).toBe(true);
  });

  it("shows Loading as a status, and a failed load shows the error without Loading staying up", async () => {
    let fail: (e: Error) => void = () => undefined;
    const api = { agents: vi.fn(() => new Promise((_r, j) => { fail = j; })), setAgentSudo: vi.fn(), vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    expect(screen.getByTestId("sudo-loading").getAttribute("role")).toBe("status");
    fail(new Error("boom"));
    expect((await screen.findByTestId("sudo-note")).getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId("sudo-loading")).toBeNull();
  });

  it("a failed save keeps focus on the switch, leaves it as it was and says why", async () => {
    const api = { agents: vi.fn(async () => [agent({})]), setAgentSudo: vi.fn(async () => { throw new Error("nope"); }), vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const sw = await screen.findByTestId("sudo-coder");
    sw.focus();
    fireEvent.click(sw);
    expect((await screen.findByTestId("sudo-note")).getAttribute("role")).toBe("alert");
    expect(document.activeElement).toBe(sw);
    expect((sw as HTMLInputElement).checked).toBe(false);
    expect(sw.getAttribute("aria-disabled")).toBe("false");
  });
});
