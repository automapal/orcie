import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentMenu, agentActionErrorText } from "../../src/AgentMenu";
import { Api, ApiError } from "../../src/api";

const actions = (over: Partial<Parameters<typeof AgentMenu>[0]["actions"]> = {}) => ({
  onRestart: vi.fn(async () => undefined), onLayoff: vi.fn(async () => ({})), ...over,
});

describe("agent menu (U4)", () => {
  it("restarts and says so", async () => {
    const a = actions();
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={a} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-restart"));
    await waitFor(() => expect(a.onRestart).toHaveBeenCalledWith("w1"));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("Writer was restarted.");
  });
  it("offers no lay-off for HR", () => {
    render(<AgentMenu agent={{ id: "hr", name: "HR", role: "hr" }} actions={actions()} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.queryByTestId("menu-layoff")).toBeNull();
    expect(screen.getByTestId("menu-restart")).toBeInTheDocument();
  });
  it("lays off only after the exact name is typed, archive on by default", async () => {
    const onLaidOff = vi.fn();
    const a = actions({ onLayoff: vi.fn(async () => ({ archive: "w1-x.tar.gz" })) });
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={a} onLaidOff={onLaidOff} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-layoff"));
    const submit = screen.getByTestId("layoff-submit");
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByTestId("layoff-confirm"), { target: { value: "writer" } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByTestId("layoff-confirm"), { target: { value: "Writer" } });
    expect(submit).toBeEnabled();
    expect(screen.getByTestId("layoff-archive")).toBeChecked();
    fireEvent.click(submit);
    await waitFor(() => expect(a.onLayoff).toHaveBeenCalledWith("w1", "Writer", true));
    await waitFor(() => expect(onLaidOff).toHaveBeenCalledWith("w1-x.tar.gz"));
    expect(screen.queryByTestId("layoff-dialog")).toBeNull();
  });
  it("keeps the dialog open with the client's own text when the server refuses", async () => {
    const a = actions({ onLayoff: vi.fn(async () => { throw new ApiError(500); }) });
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={a} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-layoff"));
    fireEvent.click(screen.getByTestId("layoff-archive"));
    fireEvent.change(screen.getByTestId("layoff-confirm"), { target: { value: "Writer" } });
    fireEvent.click(screen.getByTestId("layoff-submit"));
    expect(await screen.findByTestId("layoff-error")).toHaveTextContent("The archive could not be made, so nothing was changed.");
    expect(a.onLayoff).toHaveBeenCalledWith("w1", "Writer", false);
    expect(screen.getByTestId("layoff-dialog")).toBeInTheDocument();
  });
  it("words each refusal itself", () => {
    expect(agentActionErrorText(new ApiError(400, "confirm_mismatch"), "layoff")).toMatch(/doesn't match/);
    expect(agentActionErrorText(new ApiError(409, "hr"), "layoff")).toBe("HR can't be laid off.");
    expect(agentActionErrorText(new ApiError(503), "restart")).toMatch(/Docker/);
  });
});

describe("api for U4", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  it("posts {} to restart and {confirm, archive} to layoff, and keeps only a plain archive name", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return json({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" });
      calls.push({ url, body: String(init?.body ?? "") });
      return url.endsWith("layoff") ? json({ retired: true, archive: "../evil" }) : json({ restarted: true });
    });
    const api = new Api({ fetch: fetch as unknown as typeof globalThis.fetch });
    await api.session();
    await api.restartAgent("w1");
    expect(await api.layoffAgent("w1", "Writer", true)).toEqual({});
    expect(calls.map((c) => [c.url, JSON.parse(c.body)])).toEqual([["/api/agents/w1/restart", {}], ["/api/agents/w1/layoff", { confirm: "Writer", archive: true }]]);
  });
});
