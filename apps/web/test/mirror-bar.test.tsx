// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MirrorBar } from "../src/MirrorBar";

const mine = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }];

describe("MirrorBar", () => {
  it("is read-only: only Add my agent and Leave, no message box", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onLeave={vi.fn()} />);
    expect(screen.getByTestId("mirror-line").textContent).toContain("Acme");
    expect(screen.getByTestId("mirror-add")).toBeTruthy();
    expect(screen.getByTestId("mirror-leave")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("adds the picked agent of mine and hides ones already added", async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(<MirrorBar mirror={{ hostOrg: "Acme", state: "active", agents: [{ agentId: "a2", name: "Mina" }] }} myAgents={mine} onAdd={onAdd} onLeave={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mirror-add"));
    expect(screen.queryByLabelText("Mina", { selector: "input" })).toBeNull();
    fireEvent.click(screen.getByLabelText("Scout"));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("a1"));
  });
  it("leaves, and shows an error when it fails", async () => {
    const onLeave = vi.fn().mockRejectedValue(new Error("x"));
    render(<MirrorBar mirror={{ hostOrg: "Acme", state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onLeave={onLeave} />);
    fireEvent.click(screen.getByTestId("mirror-leave"));
    await waitFor(() => expect(screen.getByTestId("mirror-error")).toBeTruthy());
  });
  it("an ended room has no controls", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", state: "ended", agents: [] }} myAgents={mine} onAdd={vi.fn()} onLeave={vi.fn()} />);
    expect(screen.queryByTestId("mirror-add")).toBeNull();
    expect(screen.queryByTestId("mirror-leave")).toBeNull();
    expect(screen.getByTestId("mirror-line").textContent).toContain("ended");
  });
});
