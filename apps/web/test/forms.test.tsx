import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { CreateAgentForm } from "../src/CreateAgentForm";
import { CreateRoomForm } from "../src/CreateRoomForm";
import type { AgentView } from "../src/contract";

const agent = (id: string, name: string): AgentView => ({ id, name, kind: "container", providerId: "fake", model: "m", status: "idle", workingIn: [], role: "worker", resources: { cpus: 1, memoryMb: 2048 }, dmId: `dm-${id}`, profile: { role: "", description: "", instructions: "" } });

describe("CreateAgentForm", () => {
  it("submits the closed body with the chosen provider", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }]} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann the helper" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "Ann the helper", providerId: "fake" }));
  });
  it("blocks a name the contract would refuse, before any request", () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }]} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "bad/name" } });
    expect(screen.getByTestId("agent-create")).toBeDisabled();
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.getByTestId("agent-name-hint")).toBeInTheDocument();
  });
  it("blocks an empty name and one longer than 40 characters", () => {
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }]} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(screen.getByTestId("agent-create")).toBeDisabled();
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "x".repeat(41) } });
    expect(screen.getByTestId("agent-create")).toBeDisabled();
  });
  it("shows its own text for a refused request, never the server's reason", async () => {
    const onCreate = vi.fn(async () => { throw new ApiError(400); });
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }]} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(await screen.findByTestId("form-error")).toHaveTextContent(/name|provider/i);
  });
  it("does not submit twice while a request is running", async () => {
    let release!: () => void;
    const onCreate = vi.fn(() => new Promise<void>((r) => { release = r; }));
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }]} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(onCreate).toHaveBeenCalledTimes(1);
    release();
  });
  it("offers the providers it is given and sends the chosen one", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }, { id: "claude", label: "Claude" }]} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.change(screen.getByTestId("agent-provider"), { target: { value: "claude" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "Ann", providerId: "claude" }));
  });
  it("shows a provider that is not signed in as unavailable and never sends it", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={[{ id: "claude", label: "Claude", ready: false }, { id: "fake", label: "Echo", ready: true }]} onCreate={onCreate} onCancel={() => undefined} />);
    expect(screen.getByRole("option", { name: /Claude.*sign-in needed/ })).toBeDisabled();
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "Ann", providerId: "fake" }));
  });
  it("tells the owner how to sign in when no provider is ready", () => {
    render(<CreateAgentForm providers={[{ id: "claude", label: "Claude", ready: false }]} onCreate={async () => undefined} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    expect(screen.getByTestId("no-ready-provider")).toHaveTextContent("./orcie setup");
    expect(screen.getByTestId("agent-create")).toBeDisabled();
  });
  it("cannot create without any provider", () => {
    render(<CreateAgentForm providers={[]} onCreate={async () => undefined} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    expect(screen.getByTestId("agent-create")).toBeDisabled();
  });
  it("cancels", () => {
    const onCancel = vi.fn();
    render(<CreateAgentForm providers={[{ id: "fake", label: "Echo" }]} onCreate={async () => undefined} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId("form-cancel"));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("CreateRoomForm", () => {
  const agents = [agent("a1", "Ann"), agent("b1", "Bob")];
  it("submits the title and the chosen agents", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateRoomForm agents={agents} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Team" } });
    fireEvent.click(screen.getByLabelText("Ann"));
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ title: "Team", agentIds: ["a1"] }));
  });
  it("allows a room with no agents", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateRoomForm agents={agents} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Empty" } });
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ title: "Empty", agentIds: [] }));
  });
  it("blocks an empty title and one over 60 characters", () => {
    render(<CreateRoomForm agents={agents} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(screen.getByTestId("room-create")).toBeDisabled();
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("room-create")).toBeDisabled();
  });
  it("renders agent names as plain text", () => {
    render(<CreateRoomForm agents={[agent("a1", "<b>x</b>")]} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(document.querySelector("form b")).toBeNull();
  });
  it("shows its own text when an agent was not found", async () => {
    const onCreate = vi.fn(async () => { throw new ApiError(404); });
    render(<CreateRoomForm agents={agents} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Team" } });
    fireEvent.click(screen.getByTestId("room-create"));
    expect(await screen.findByTestId("form-error")).toHaveTextContent(/agent/i);
  });
});

describe("CreateAgentForm resources", () => {
  const providers = [{ id: "fake", label: "Echo", ready: true }];
  it("sends no resources unless the owner picks them, so the server default applies", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={providers} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "Ann", providerId: "fake" }));
  });
  it("sends the chosen CPU and memory", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={providers} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.change(screen.getByTestId("agent-cpus"), { target: { value: "2" } });
    fireEvent.change(screen.getByTestId("agent-memory"), { target: { value: "4096" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "Ann", providerId: "fake", resources: { cpus: 2, memoryMb: 4096 } }));
  });
  it("fills in the default for the other value when only one is chosen", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={providers} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.change(screen.getByTestId("agent-cpus"), { target: { value: "0.5" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "Ann", providerId: "fake", resources: { cpus: 0.5, memoryMb: 2048 } }));
  });
  it("keeps the resources section collapsed by default", () => {
    render(<CreateAgentForm providers={providers} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(screen.getByTestId("agent-resources-section")).not.toHaveAttribute("open");
  });
  it("offers only values within the server's lower bounds", () => {
    render(<CreateAgentForm providers={providers} onCreate={async () => undefined} onCancel={() => undefined} />);
    const cpus = Array.from(screen.getByTestId("agent-cpus").querySelectorAll("option")).map((o) => o.getAttribute("value")).filter((v) => v !== "");
    const mem = Array.from(screen.getByTestId("agent-memory").querySelectorAll("option")).map((o) => o.getAttribute("value")).filter((v) => v !== "");
    expect(cpus.every((v) => Number(v) >= 0.25)).toBe(true);
    expect(mem.every((v) => Number(v) >= 256)).toBe(true);
  });
  it("explains a refusal that may be about the host's limits", async () => {
    const { ApiError } = await import("../src/api");
    render(<CreateAgentForm providers={providers} onCreate={async () => { throw new ApiError(400); }} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.change(screen.getByTestId("agent-cpus"), { target: { value: "8" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(await screen.findByTestId("form-error")).toHaveTextContent(/CPU|memory/);
  });
});

describe("hiring limits and refusals, chosen by the server's code", () => {
  const providers = [{ id: "fake", label: "Echo", ready: true }];
  it.each([
    [409, "name_taken", /already used/i],
    [409, "agent_limit", /most agents/i],
    [429, "hire_rate", /too many agents in the last hour/i],
  ])("status %i with code %s shows its own text", async (status, code, text) => {
    const { ApiError } = await import("../src/api");
    render(<CreateAgentForm providers={providers} onCreate={async () => { throw new ApiError(status, code); }} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(await screen.findByTestId("form-error")).toHaveTextContent(text);
  });
  it("never shows the full-workspace text for a 409 without that code", async () => {
    const { ApiError } = await import("../src/api");
    render(<CreateAgentForm providers={providers} onCreate={async () => { throw new ApiError(409); }} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "Ann" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(await screen.findByTestId("form-error")).not.toHaveTextContent(/most agents/i);
  });
});
